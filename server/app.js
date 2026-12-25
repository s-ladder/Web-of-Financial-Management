import express from 'express';
import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { createGzip } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { allCategories, categoriesForProfile, createDatabase, profileTypes } from './database.js';
import { parseXlsx } from './xlsx.js';

const scrypt = promisify(scryptCallback);
const currentFile = fileURLToPath(import.meta.url);
const projectRoot = path.dirname(path.dirname(currentFile));
const publicDirectory = path.join(projectRoot, 'public');
const sessionCookie = 'fencun_session';
const sessionDuration = 7 * 24 * 60 * 60 * 1000;
const passwordPolicy = /^(?=.*[A-Za-z])(?=.*\d).{8,72}$/;

function hashSessionToken(token) {
  return createHash('sha256').update(token).digest('hex');
}

function publicUser(row) {
  return {
    id: Number(row.id),
    name: row.name,
    email: row.email,
    profileType: row.profileType ?? 'student',
    isGuest: Boolean(row.isGuest),
    onboardingDone: Boolean(row.onboardingDone),
    needsRecoveryKey: !row.isGuest && row.hasRecoveryKey !== undefined ? !Number(row.hasRecoveryKey) : false,
  };
}

async function verifyScrypt(secret, salt, expectedHex) {
  if (!salt || !expectedHex || typeof expectedHex !== 'string') return false;
  const derived = await scrypt(String(secret ?? '').slice(0, 72), salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return timingSafeEqual(derived, expected);
}

function formatUtcDate(date) {
  return date.toISOString().slice(0, 10);
}

function weeklyRanges(anchorDateStr) {
  const anchor = new Date(`${anchorDateStr}T00:00:00Z`);
  const day = anchor.getUTCDay(); // 0=Sun..6=Sat
  const diffToMonday = day === 0 ? -6 : 1 - day;
  const currentMonday = new Date(anchor);
  currentMonday.setUTCDate(anchor.getUTCDate() + diffToMonday);

  return Array.from({ length: 8 }, (_, index) => {
    const start = new Date(currentMonday);
    start.setUTCDate(currentMonday.getUTCDate() - (7 - index) * 7);
    const end = new Date(start);
    end.setUTCDate(start.getUTCDate() + 6);
    const startStr = formatUtcDate(start);
    const endStr = formatUtcDate(end);
    return {
      start: startStr,
      end: endStr,
      label: `${String(start.getUTCMonth() + 1).padStart(2, '0')}/${String(start.getUTCDate()).padStart(2, '0')}`,
      rangeLabel: `${startStr.slice(5)} ~ ${endStr.slice(5)}`,
    };
  });
}

function formatCentsYuan(cents) {
  return `¥${(Number(cents || 0) / 100).toFixed(2)}`;
}

function analyzePatterns(rows, { startDate, endDate, windowDays }) {
  const expenseRows = rows.filter((row) => row.kind === 'expense');
  const incomeRows = rows.filter((row) => row.kind === 'income');
  const totalExpense = expenseRows.reduce((sum, row) => sum + Number(row.amount || 0), 0);
  const totalIncome = incomeRows.reduce((sum, row) => sum + Number(row.amount || 0), 0);
  const activeDates = new Set(expenseRows.map((row) => row.occurredOn));

  // 1. Weekday rhythm (Mon..Sun, order index 1..6, 0)
  const weekdayOrder = [
    { utcDay: 1, label: '周一', shortLabel: '一', isWeekend: false },
    { utcDay: 2, label: '周二', shortLabel: '二', isWeekend: false },
    { utcDay: 3, label: '周三', shortLabel: '三', isWeekend: false },
    { utcDay: 4, label: '周四', shortLabel: '四', isWeekend: false },
    { utcDay: 5, label: '周五', shortLabel: '五', isWeekend: false },
    { utcDay: 6, label: '周六', shortLabel: '六', isWeekend: true },
    { utcDay: 0, label: '周日', shortLabel: '日', isWeekend: true },
  ];
  const weekdayBuckets = new Map(weekdayOrder.map((meta) => [meta.utcDay, { ...meta, amount: 0, count: 0, dates: new Set() }]));
  for (const row of expenseRows) {
    const utcDay = new Date(`${row.occurredOn}T00:00:00Z`).getUTCDay();
    const bucket = weekdayBuckets.get(utcDay);
    if (!bucket) continue;
    bucket.amount += Number(row.amount || 0);
    bucket.count += 1;
    bucket.dates.add(row.occurredOn);
  }
  const weekdaySeries = weekdayOrder.map((meta) => {
    const bucket = weekdayBuckets.get(meta.utcDay);
    return {
      utcDay: meta.utcDay,
      label: meta.label,
      shortLabel: meta.shortLabel,
      isWeekend: meta.isWeekend,
      amount: bucket.amount,
      count: bucket.count,
      activeDays: bucket.dates.size,
      share: totalExpense > 0 ? Number((bucket.amount / totalExpense * 100).toFixed(1)) : 0,
    };
  });
  const weekdayRows = weekdaySeries.filter((d) => !d.isWeekend);
  const weekendRows = weekdaySeries.filter((d) => d.isWeekend);
  const weekdayAmount = weekdayRows.reduce((s, d) => s + d.amount, 0);
  const weekendAmount = weekendRows.reduce((s, d) => s + d.amount, 0);
  const weekdayActive = weekdayRows.reduce((s, d) => s + d.activeDays, 0);
  const weekendActive = weekendRows.reduce((s, d) => s + d.activeDays, 0);
  // Daily intensity across the 90-day calendar (approx 5:2 weekday vs weekend slots)
  const totalWeeks = Math.max(1, windowDays / 7);
  const weekdayCalendarAvg = Math.round(weekdayAmount / (totalWeeks * 5));
  const weekendCalendarAvg = Math.round(weekendAmount / (totalWeeks * 2));
  let rhythmLabel = '暂无数据';
  let rhythmPreference = 'none';
  if (expenseRows.length > 0) {
    if (weekendCalendarAvg > weekdayCalendarAvg * 1.2) {
      rhythmPreference = 'weekend';
      rhythmLabel = '周末更活跃';
    } else if (weekdayCalendarAvg > weekendCalendarAvg * 1.2) {
      rhythmPreference = 'weekday';
      rhythmLabel = '工作日更集中';
    } else {
      rhythmPreference = 'balanced';
      rhythmLabel = '全周均衡';
    }
  }
  const peakWeekday = expenseRows.length > 0
    ? [...weekdaySeries].sort((a, b) => b.amount - a.amount || b.count - a.count)[0]
    : null;

  // 2. Time-of-day lifestyle buckets from detailTime
  const periodDefs = [
    { key: 'morning', label: '清晨早起', rangeLabel: '05:00–08:59' },
    { key: 'forenoon', label: '上午时段', rangeLabel: '09:00–11:59' },
    { key: 'afternoon', label: '午间午后', rangeLabel: '12:00–16:59' },
    { key: 'evening', label: '傍晚晚间', rangeLabel: '17:00–20:59' },
    { key: 'night', label: '夜间休息', rangeLabel: '21:00–04:59' },
  ];
  const periodMap = new Map(periodDefs.map((p) => [p.key, { ...p, count: 0, amount: 0 }]));
  let timedCount = 0;
  for (const row of expenseRows) {
    const timeText = typeof row.detailTime === 'string' ? row.detailTime.trim() : '';
    const match = /^(\d{2}):\d{2}/.exec(timeText);
    if (!match) continue;
    timedCount += 1;
    const hour = Number(match[1]);
    let key = 'night';
    if (hour >= 5 && hour <= 8) key = 'morning';
    else if (hour >= 9 && hour <= 11) key = 'forenoon';
    else if (hour >= 12 && hour <= 16) key = 'afternoon';
    else if (hour >= 17 && hour <= 20) key = 'evening';
    const target = periodMap.get(key);
    target.count += 1;
    target.amount += Number(row.amount || 0);
  }
  const timeBuckets = periodDefs.map((p) => {
    const item = periodMap.get(p.key);
    return {
      key: item.key,
      label: item.label,
      rangeLabel: item.rangeLabel,
      count: item.count,
      amount: item.amount,
      share: timedCount > 0 ? Number((item.count / timedCount * 100).toFixed(1)) : 0,
    };
  });
  const topPeriod = timedCount > 0
    ? [...timeBuckets].sort((a, b) => b.count - a.count || b.amount - a.amount)[0]
    : null;

  // 3. Top locations
  const locationMap = new Map();
  for (const row of expenseRows) {
    const loc = typeof row.location === 'string' ? row.location.trim() : '';
    if (!loc) continue;
    const prev = locationMap.get(loc) || { location: loc, count: 0, amount: 0 };
    prev.count += 1;
    prev.amount += Number(row.amount || 0);
    locationMap.set(loc, prev);
  }
  const topLocations = [...locationMap.values()]
    .sort((a, b) => b.count - a.count || b.amount - a.amount)
    .slice(0, 5)
    .map((item) => ({
      ...item,
      share: expenseRows.length > 0 ? Number((item.count / expenseRows.length * 100).toFixed(1)) : 0,
    }));

  // 4. Recurring lifestyle habits (same project/content/category across >= 2 distinct dates)
  const habitMap = new Map();
  for (const row of expenseRows) {
    const label = String(row.project || row.content || row.category || '').trim();
    if (!label) continue;
    const key = `${row.category}::${label.toLowerCase()}`;
    const entry = habitMap.get(key) || {
      name: label,
      category: row.category,
      count: 0,
      totalAmount: 0,
      dates: [],
    };
    entry.count += 1;
    entry.totalAmount += Number(row.amount || 0);
    entry.dates.push(row.occurredOn);
    habitMap.set(key, entry);
  }
  const recurringItems = [...habitMap.values()]
    .map((entry) => {
      const uniqueDates = [...new Set(entry.dates)].sort();
      let avgIntervalDays = null;
      if (uniqueDates.length >= 2) {
        const firstMs = new Date(`${uniqueDates[0]}T00:00:00Z`).valueOf();
        const lastMs = new Date(`${uniqueDates[uniqueDates.length - 1]}T00:00:00Z`).valueOf();
        const spanDays = Math.max(1, Math.round((lastMs - firstMs) / 86_400_000));
        avgIntervalDays = Number((spanDays / (uniqueDates.length - 1)).toFixed(1));
      }
      return {
        name: entry.name,
        category: entry.category,
        count: entry.count,
        distinctDays: uniqueDates.length,
        avgAmount: Math.round(entry.totalAmount / entry.count),
        totalAmount: entry.totalAmount,
        avgIntervalDays,
      };
    })
    .filter((item) => item.count >= 2 && item.distinctDays >= 2)
    .sort((a, b) => b.count - a.count || b.totalAmount - a.totalAmount)
    .slice(0, 5);

  // 5. Ticket size distribution
  const sortedAmounts = expenseRows.map((row) => Number(row.amount || 0)).sort((a, b) => a - b);
  const avgAmount = expenseRows.length > 0 ? Math.round(totalExpense / expenseRows.length) : 0;
  const medianAmount = sortedAmounts.length > 0
    ? sortedAmounts[Math.floor(sortedAmounts.length / 2)]
    : 0;
  const smallCount = expenseRows.filter((row) => Number(row.amount || 0) <= 2000).length;
  const mediumCount = expenseRows.filter((row) => {
    const a = Number(row.amount || 0);
    return a > 2000 && a <= 10000;
  }).length;
  const largeCount = expenseRows.filter((row) => Number(row.amount || 0) > 10000).length;
  const smallShare = expenseRows.length > 0 ? Number((smallCount / expenseRows.length * 100).toFixed(1)) : 0;

  // 6. Data-grounded lifestyle insights
  const insights = [];
  if (expenseRows.length === 0) {
    insights.push({
      tag: '起步记录',
      title: '最近 90 天暂无支出流水',
      detail: '连续记账 3 天以上并补充时间、地点和项目后，系统会自动分析你的周节律、作息时段与常去场景习惯。',
      tone: 'neutral',
    });
  } else {
    if (rhythmPreference === 'weekend') {
      insights.push({
        tag: '周节律',
        title: `周末支出强度高于工作日（日均 ${formatCentsYuan(weekendCalendarAvg)}）`,
        detail: `${peakWeekday.label}消费最集中，占近 90 天总支出的 ${peakWeekday.share}%，偏社交或休闲放松节奏。`,
        tone: 'warn',
      });
    } else if (rhythmPreference === 'weekday') {
      insights.push({
        tag: '周节律',
        title: `工作日支出更稳定（日均 ${formatCentsYuan(weekdayCalendarAvg)}）`,
        detail: `工作日共消费 ${weekdayAmount > 0 ? Math.round(weekdayAmount / totalExpense * 100) : 0}% 的支出，${peakWeekday.label}通常开支最多。`,
        tone: 'accent',
      });
    } else if (peakWeekday) {
      insights.push({
        tag: '周节律',
        title: '工作日与周末消费节奏整体均衡',
        detail: `周一至周日支出分布较为平稳，其中${peakWeekday.label}相对较高（${formatCentsYuan(peakWeekday.amount)}）。`,
        tone: 'positive',
      });
    }

    if (timedCount >= 3 && topPeriod) {
      const nightBucket = timeBuckets.find((b) => b.key === 'night');
      const morningBucket = timeBuckets.find((b) => b.key === 'morning');
      let routineDetail = `共 ${timedCount} 笔记录包含具体时间，其中 ${topPeriod.label}（${topPeriod.rangeLabel}）占 ${topPeriod.share}%。`;
      if (nightBucket && nightBucket.share >= 20) {
        routineDetail += ` 21:00 后夜间消费占比 ${nightBucket.share}%，可留意夜宵或夜间冲动消费。`;
      } else if (morningBucket && morningBucket.share >= 20) {
        routineDetail += ` 清晨时段占比 ${morningBucket.share}%，早间生活规律明显。`;
      }
      insights.push({
        tag: '作息时段',
        title: `消费高峰集中在${topPeriod.label}`,
        detail: routineDetail,
        tone: nightBucket && nightBucket.share >= 25 ? 'warn' : 'accent',
      });
    } else {
      insights.push({
        tag: '作息时段',
        title: '时间维度样本较少',
        detail: `近 90 天仅 ${timedCount} 笔填写了具体时间，记账或导入时带入“时间”字段即可自动识别早起/夜间作息规律。`,
        tone: 'neutral',
      });
    }

    if (recurringItems.length > 0) {
      const topHabit = recurringItems[0];
      insights.push({
        tag: '复购习惯',
        title: `「${topHabit.name}」是最稳定的日常消费习惯`,
        detail: `近 90 天共出现 ${topHabit.count} 次（跨 ${topHabit.distinctDays} 天），单次均价 ${formatCentsYuan(topHabit.avgAmount)}${topHabit.avgIntervalDays ? `，约每 ${topHabit.avgIntervalDays} 天一次` : ''}。`,
        tone: 'positive',
      });
    }

    if (smallShare >= 60) {
      insights.push({
        tag: '金额结构',
        title: `小额高频特征明显（¥20 以内占 ${smallShare}%）`,
        detail: `单笔支出中位数为 ${formatCentsYuan(medianAmount)}、均值 ${formatCentsYuan(avgAmount)}；琐碎小额累计影响月度结余，可重点关注日常微消费。`,
        tone: 'warn',
      });
    } else {
      insights.push({
        tag: '金额结构',
        title: `单笔均额 ${formatCentsYuan(avgAmount)} · 中位数 ${formatCentsYuan(medianAmount)}`,
        detail: `小额（≤¥20）${smallCount} 笔、常规（¥20–¥100）${mediumCount} 笔、大额（>¥100）${largeCount} 笔，大额集中开支占比可控。`,
        tone: 'accent',
      });
    }
  }

  return {
    window: {
      startDate,
      endDate,
      days: windowDays,
      expenseCount: expenseRows.length,
      incomeCount: incomeRows.length,
      totalExpense,
      totalIncome,
      activeDays: activeDates.size,
    },
    weekdayRhythm: {
      rhythmLabel,
      preference: rhythmPreference,
      weekdayAmount,
      weekendAmount,
      weekdayActiveDays: weekdayActive,
      weekendActiveDays: weekendActive,
      weekdayDailyAvg: weekdayCalendarAvg,
      weekendDailyAvg: weekendCalendarAvg,
      peakWeekday,
      series: weekdaySeries,
    },
    timePeriods: {
      timedCount,
      untimedCount: expenseRows.length - timedCount,
      topPeriod,
      buckets: timeBuckets,
    },
    topLocations,
    recurringItems,
    ticketProfile: {
      avgAmount,
      medianAmount,
      smallCount,
      smallShare,
      mediumCount,
      largeCount,
    },
    insights,
  };
}

function cookieValue(header, name) {
  for (const part of (header ?? '').split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() === name) return part.slice(separator + 1).trim();
  }
  return '';
}

function monthKey(value) {
  if (typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value)) return value;
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

function monthRange(month) {
  const [year, index] = month.split('-').map(Number);
  const first = new Date(Date.UTC(year, index - 1, 1));
  const previous = new Date(Date.UTC(year, index - 6, 1));
  return {
    first: `${previous.getUTCFullYear()}-${String(previous.getUTCMonth() + 1).padStart(2, '0')}`,
    last: month,
    labels: Array.from({ length: 6 }, (_, offset) => {
      const date = new Date(first);
      date.setUTCMonth(date.getUTCMonth() - (5 - offset));
      const key = `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
      return { key, label: `${date.getUTCMonth() + 1}月` };
    }),
  };
}

function parseAmountCents(raw) {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0 || raw > 100000000) return NaN;
    return Math.round((raw + 1e-9) * 100);
  }
  if (typeof raw === 'string') {
    const cleaned = raw.trim().replace(/[￥¥,\s]/g, '');
    const match = /^(0|[1-9]\d*)(?:\.(\d+))?$/.exec(cleaned);
    if (!match) return NaN;
    const yuan = Number(match[1]);
    const frac = (match[2] || '').padEnd(3, '0');
    const cents = yuan * 100 + Number(frac.slice(0, 2)) + (Number(frac[2]) >= 5 ? 1 : 0);
    if (!Number.isSafeInteger(cents) || cents < 1 || cents > 10000000000) return NaN;
    return cents;
  }
  return NaN;
}

function safeTransaction(input, { maxDate = '' } = {}) {
  if (!input || !['expense', 'income'].includes(input.kind)) return { error: '请选择收入或支出。' };
  const amountCents = parseAmountCents(input.amount);
  if (!Number.isSafeInteger(amountCents) || amountCents < 1 || amountCents > 10000000000) {
    if (Number.isFinite(Number(input.amount)) && Number(input.amount) > 0 && Number(input.amount) < 0.01) {
      return { error: '金额至少为 0.01 元。' };
    }
    return { error: '金额需大于 0 且不超过 1 亿元。' };
  }

  const categoryList = allCategories()[input.kind];
  if (!categoryList.includes(input.category)) return { error: '请选择有效的分类。' };
  if (typeof input.occurredOn !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(input.occurredOn)) {
    return { error: '请选择有效日期。' };
  }
  const parsedDate = new Date(`${input.occurredOn}T00:00:00Z`);
  if (Number.isNaN(parsedDate.valueOf()) || parsedDate.toISOString().slice(0, 10) !== input.occurredOn) {
    return { error: '请选择有效日期。' };
  }
  if (maxDate && input.occurredOn > maxDate) {
    return { error: '日期不能晚于今天。' };
  }
  const projectValue = Object.hasOwn(input, 'project') ? input.project : input.note;
  const project = typeof projectValue === 'string' ? projectValue.trim() : '';
  const detailTime = typeof input.detailTime === 'string' ? input.detailTime.trim() : '';
  const location = typeof input.location === 'string' ? input.location.trim() : '';
  const content = typeof input.content === 'string' ? input.content.trim() : '';
  if (project.length > 120) return { error: '项目不能超过 120 个字。' };
  if (detailTime && !/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(detailTime)) {
    return { error: '具体时间请使用 24 小时制时分秒。' };
  }
  if (location.length > 80) return { error: '地点不能超过 80 个字。' };
  if (content.length > 120) return { error: '内容不能超过 120 个字。' };

  return {
    value: {
      kind: input.kind,
      amount: amountCents,
      category: input.category,
      project,
      note: project,
      occurredOn: input.occurredOn,
      detailTime: detailTime && detailTime.length === 5 ? `${detailTime}:00` : detailTime,
      location,
      content,
    },
  };
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (quoted) {
      if (character === '"' && text[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (character === '"') {
        quoted = false;
      } else {
        field += character;
      }
    } else if (character === '"' && field.length === 0) {
      quoted = true;
    } else if (character === ',') {
      row.push(field);
      field = '';
    } else if (character === '\n' || character === '\r') {
      if (character === '\r' && text[index + 1] === '\n') index += 1;
      row.push(field);
      if (row.some((value) => value.trim() !== '')) rows.push(row);
      row = [];
      field = '';
    } else {
      field += character;
    }
  }
  if (quoted) throw new Error('CSV 中有未闭合的引号。');
  row.push(field);
  if (row.some((value) => value.trim() !== '')) rows.push(row);
  return rows;
}

function amountFromCsv(value) {
  const cleaned = String(value ?? '').trim().replace(/[￥¥,\s]/g, '');
  if (!/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(cleaned)) return NaN;
  const parsed = Number(cleaned);
  if (!Number.isFinite(parsed) || parsed <= 0) return NaN;
  if (/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(cleaned)) return cleaned;
  // Normalize Excel IEEE-754 floating-point tails such as "16.989999999999998" -> "16.99"
  return (Math.round((parsed + 1e-9) * 100) / 100).toFixed(2);
}

function normalizeImportDate(value) {
  const text = String(value ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const slashMatch = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/.exec(text);
  if (slashMatch) {
    return `${slashMatch[1]}-${slashMatch[2].padStart(2, '0')}-${slashMatch[3].padStart(2, '0')}`;
  }
  if (/^\d+(?:\.\d+)?$/.test(text)) {
    const serial = Math.floor(Number(text));
    if (serial >= 20000 && serial <= 80000) {
      return new Date(Date.UTC(1899, 11, 30) + serial * 86_400_000).toISOString().slice(0, 10);
    }
  }
  return text;
}

function normalizeImportTime(value) {
  const text = String(value ?? '').trim();
  if (!text) return '';
  const hmsMatch = /^(\d{1,2}):([0-5]\d)(?::([0-5]\d))?$/.exec(text);
  if (hmsMatch) {
    const hour = Number(hmsMatch[1]);
    if (hour >= 0 && hour <= 23) {
      return `${String(hour).padStart(2, '0')}:${hmsMatch[2]}:${hmsMatch[3] ?? '00'}`;
    }
  }
  if (/^\d+(?:\.\d+)?$/.test(text)) {
    const numeric = Number(text);
    const fraction = numeric >= 1 ? numeric - Math.floor(numeric) : numeric;
    if (numeric >= 0 && (numeric < 1 || fraction > 0)) {
      const totalSeconds = Math.round(fraction * 86_400) % 86_400;
      const hours = String(Math.floor(totalSeconds / 3600)).padStart(2, '0');
      const minutes = String(Math.floor((totalSeconds % 3600) / 60)).padStart(2, '0');
      const seconds = String(totalSeconds % 60).padStart(2, '0');
      return `${hours}:${minutes}:${seconds}`;
    }
  }
  return text;
}

function generateRecoveryKey() {
  const hex = randomBytes(8).toString('hex').toUpperCase();
  return `${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}`;
}

function normalizeRecoveryKey(value) {
  return String(value ?? '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function compressionMiddleware(req, res, next) {
  if (req.method === 'HEAD') return next();
  const acceptEncoding = String(req.headers['accept-encoding'] || '');
  if (!/\bgzip\b/i.test(acceptEncoding)) return next();

  const origWrite = res.write.bind(res);
  const origEnd = res.end.bind(res);
  let decided = false;
  let encoder = null;

  const decide = (chunk) => {
    if (decided) return;
    decided = true;
    const contentType = String(res.getHeader('Content-Type') || '');
    const lengthHeader = res.getHeader('Content-Length');
    const bodySize = lengthHeader !== undefined
      ? Number(lengthHeader)
      : (chunk && typeof chunk !== 'function' ? Buffer.byteLength(chunk) : 0);
    const compressible = /(?:^text\/|application\/(?:json|javascript)|image\/svg\+xml)/i.test(contentType);
    if (
      res.statusCode < 200
      || res.statusCode === 204
      || res.statusCode === 304
      || res.getHeader('Content-Encoding')
      || !compressible
      || (Number.isFinite(bodySize) && bodySize < 1024)
    ) {
      return;
    }
    res.removeHeader('Content-Length');
    res.setHeader('Content-Encoding', 'gzip');
    res.append('Vary', 'Accept-Encoding');
    encoder = createGzip({ level: 6 });
    let socketBlocked = false;
    encoder.on('data', (out) => {
      if (origWrite(out) === false) socketBlocked = true;
    });
    encoder.on('drain', () => {
      if (!socketBlocked) res.emit('drain');
    });
    res.on('drain', () => {
      socketBlocked = false;
    });
    encoder.on('end', () => { origEnd(); });
    encoder.on('error', () => { origEnd(); });
  };

  res.write = (chunk, encoding, callback) => {
    decide(chunk);
    if (encoder) return encoder.write(chunk, encoding, callback);
    return origWrite(chunk, encoding, callback);
  };
  res.end = (chunk, encoding, callback) => {
    decide(typeof chunk === 'function' ? null : chunk);
    if (encoder) {
      if (typeof chunk === 'function') {
        callback = chunk;
        chunk = undefined;
      }
      return encoder.end(chunk, encoding, callback);
    }
    return origEnd(chunk, encoding, callback);
  };
  return next();
}

export async function createApp({
  databasePath = process.env.DATABASE_PATH || path.join(projectRoot, 'data', 'ledger.sqlite'),
  databaseUrl = process.env.DATABASE_URL,
  demoMode = process.env.NODE_ENV !== 'production' && process.env.DISABLE_DEMO !== 'true',
  allowLocalSqlite = false,
  publicDir = publicDirectory,
} = {}) {
  const app = express();
  const db = await createDatabase(databasePath, { seedDemo: demoMode, databaseUrl, allowLocalSqlite });
  const isHttpsProd = process.env.NODE_ENV === 'production' && !allowLocalSqlite;
  const loginAttempts = new Map();
  const ipAuthAttempts = new Map();
  const registerAttempts = new Map();
  const guestAttempts = new Map();
  const joinAttempts = new Map();
  const accountAttempts = new Map();
  const accessRequestAttempts = new Map();
  const commentAttempts = new Map();
  const recentViewAudit = new Map();
  const authLimiterWindow = 15 * 60 * 1000;
  const guestRetentionMs = 7 * 24 * 60 * 60 * 1000;
  const auditRetentionMs = 180 * 24 * 60 * 60 * 1000;
  let lastGuestCleanup = 0;

  app.locals.database = db;
  app.disable('x-powered-by');
  if (isHttpsProd) app.set('trust proxy', 1);
  app.use(compressionMiddleware);
  app.use((req, res, next) => {
    const headers = {
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
    };
    if (isHttpsProd) {
      headers['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
    }
    res.set(headers);
    next();
  });
  app.use(express.json({ limit: '64kb' }));

  // CSRF protection and no-store caching for API responses
  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    const fetchSite = req.get('sec-fetch-site');
    if (fetchSite === 'cross-site') {
      return res.status(403).json({ error: '禁止跨站请求。' });
    }
    const expectedHost = req.get('host');
    const origin = req.get('origin');
    const referer = req.get('referer');
    if (origin === 'null') {
      return res.status(403).json({ error: '请求来源不被允许。' });
    }
    if (origin && expectedHost) {
      try {
        if (new URL(origin).host !== expectedHost) {
          return res.status(403).json({ error: '请求来源不被允许。' });
        }
      } catch {
        return res.status(403).json({ error: '请求来源无效。' });
      }
    } else if (referer && expectedHost) {
      try {
        if (new URL(referer).host !== expectedHost) {
          return res.status(403).json({ error: '请求来源不被允许。' });
        }
      } catch {
        return res.status(403).json({ error: '请求来源无效。' });
      }
    }
    return next();
  });

  function formatUtcTimestamp(ms) {
    return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
  }

  async function cleanupStaleGuests({ force = false, retentionMs = guestRetentionMs } = {}) {
    const now = Date.now();
    if (!force && now - lastGuestCleanup < 60 * 60 * 1000) return 0;
    lastGuestCleanup = now;
    try {
      await db.run('DELETE FROM sessions WHERE expires_at <= ?', now);
      const auditCutoff = formatUtcTimestamp(now - auditRetentionMs);
      await db.run('DELETE FROM audit_logs WHERE created_at < ?', auditCutoff);
      const cutoff = formatUtcTimestamp(now - retentionMs);
      await db.run(`
        DELETE FROM audit_logs
        WHERE actor_id IN (
          SELECT id FROM users
          WHERE is_guest = TRUE
            AND created_at < ?
            AND NOT EXISTS (SELECT 1 FROM sessions s WHERE s.user_id = users.id AND s.expires_at > ?)
        ) OR target_id IN (
          SELECT id FROM users
          WHERE is_guest = TRUE
            AND created_at < ?
            AND NOT EXISTS (SELECT 1 FROM sessions s WHERE s.user_id = users.id AND s.expires_at > ?)
        )
      `, cutoff, now, cutoff, now);
      const result = await db.run(`
        DELETE FROM users
        WHERE is_guest = TRUE
          AND created_at < ?
          AND NOT EXISTS (
            SELECT 1 FROM sessions s WHERE s.user_id = users.id AND s.expires_at > ?
          )
      `, cutoff, now);
      return Number(result.changes || 0);
    } catch (error) {
      console.error('Guest cleanup error:', error?.message || error);
      return 0;
    }
  }
  app.locals.cleanupStaleGuests = cleanupStaleGuests;

  async function recordAudit({ householdId = null, actorId = null, actorName = '', targetId = null, action, detail = '' }) {
    try {
      await db.run(
        'INSERT INTO audit_logs (household_id, actor_id, actor_name, target_id, action, detail) VALUES (?, ?, ?, ?, ?, ?)',
        householdId, actorId, actorName, targetId, action, String(detail).slice(0, 200),
      );
    } catch (error) {
      console.error('Audit log error:', error?.message || error);
    }
  }

  async function setSession(res, userId) {
    const token = randomBytes(32).toString('base64url');
    const expiresAt = Date.now() + sessionDuration;
    const tokenHash = hashSessionToken(token);
    await db.run('DELETE FROM sessions WHERE expires_at <= ?', Date.now());
    await db.run('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)', tokenHash, userId, expiresAt);
    const secure = isHttpsProd ? '; Secure' : '';
    res.setHeader('Set-Cookie', `${sessionCookie}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${sessionDuration / 1000}${secure}`);
  }

  async function clearSession(req, res) {
    const token = cookieValue(req.headers.cookie, sessionCookie);
    if (token) await db.run('DELETE FROM sessions WHERE token_hash = ?', hashSessionToken(token));
    res.setHeader('Set-Cookie', `${sessionCookie}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${isHttpsProd ? '; Secure' : ''}`);
  }

  async function requireUser(req, res, next) {
    const token = cookieValue(req.headers.cookie, sessionCookie);
    const session = await db.get('SELECT user_id AS "userId", expires_at AS "expiresAt" FROM sessions WHERE token_hash = ?', hashSessionToken(token));
    if (!session || session.expiresAt <= Date.now()) {
      if (token) await db.run('DELETE FROM sessions WHERE token_hash = ?', hashSessionToken(token));
      return res.status(401).json({ error: '请先登录。' });
    }
    const row = await db.get(`
      SELECT id, name, email, profile_type AS "profileType", is_guest AS "isGuest",
        onboarding_done AS "onboardingDone",
        CASE WHEN recovery_hash IS NULL THEN 0 ELSE 1 END AS "hasRecoveryKey"
      FROM users WHERE id = ?
    `, session.userId);
    if (!row) {
      await db.run('DELETE FROM sessions WHERE token_hash = ?', hashSessionToken(token));
      return res.status(401).json({ error: '登录已失效，请重新登录。' });
    }
    req.user = publicUser(row);
    return next();
  }

  async function requireLedger(req, res, next) {
    if (req.query.scope === 'household') {
      if (req.user.isGuest) return res.status(403).json({ error: '游客模式暂不支持家庭组，请登录后使用。' });
      const membership = await db.get('SELECT household_id AS "householdId" FROM household_members WHERE user_id = ?', req.user.id);
      if (!membership) return res.status(404).json({ error: '你还没有加入家庭组。' });
      req.ledger = {
        condition: 'household_id = ?',
        value: Number(membership.householdId),
        householdId: Number(membership.householdId),
        profileType: 'family',
        readOnly: false,
      };
    } else if (req.query.scope === 'member') {
      if (req.user.isGuest) return res.status(403).json({ error: '游客模式暂不支持查看家庭成员账本。' });
      const memberId = Number(req.query.memberId);
      if (!Number.isSafeInteger(memberId) || memberId < 1 || memberId === req.user.id) {
        return res.status(400).json({ error: '请选择有效的家庭成员账本。' });
      }
      const membership = await db.get('SELECT household_id AS "householdId" FROM household_members WHERE user_id = ?', req.user.id);
      if (!membership) return res.status(404).json({ error: '你还没有加入家庭组。' });
      const targetMembership = await db.get(
        'SELECT household_id AS "householdId" FROM household_members WHERE household_id = ? AND user_id = ?',
        membership.householdId, memberId,
      );
      if (!targetMembership) return res.status(404).json({ error: '该用户不是当前家庭组成员。' });
      const access = await db.get(`
        SELECT id FROM ledger_access_requests
        WHERE household_id = ? AND requester_id = ? AND target_id = ? AND status = 'approved'
      `, membership.householdId, req.user.id, memberId);
      if (!access) return res.status(403).json({ error: '查看成员个人账本前，需要先获得对方同意。' });
      const target = await db.get('SELECT profile_type AS "profileType" FROM users WHERE id = ?', memberId);
      req.ledger = {
        condition: 'user_id = ? AND household_id IS NULL',
        value: memberId,
        householdId: null,
        auditHouseholdId: Number(membership.householdId),
        profileType: target?.profileType ?? 'student',
        readOnly: true,
        ownerUserId: memberId,
      };
    } else {
      req.ledger = {
        condition: 'user_id = ? AND household_id IS NULL',
        value: req.user.id,
        householdId: null,
        profileType: req.user.profileType,
        readOnly: false,
        ownerUserId: req.user.id,
      };
    }
    return next();
  }

  function requireRegisteredUser(req, res, next) {
    if (req.user.isGuest) return res.status(403).json({ error: '游客模式暂不支持家庭组，请登录后使用。' });
    return next();
  }

  function requireWritableLedger(req, res, next) {
    if (req.ledger?.readOnly) return res.status(403).json({ error: '当前为只读访问，只能查看和导出。' });
    return next();
  }

  async function householdDetails(userId) {
    const household = await db.get(`
      SELECT h.id, h.name, h.invite_code AS "inviteCode", hm.role
      FROM household_members hm JOIN households h ON h.id = hm.household_id
      WHERE hm.user_id = ?
    `, userId);
    if (!household) return null;
    const members = await db.all(`
      SELECT u.id, u.name, u.profile_type AS "profileType", hm.role, hm.joined_at AS "joinedAt"
      FROM household_members hm JOIN users u ON u.id = hm.user_id
      WHERE hm.household_id = ? ORDER BY CASE hm.role WHEN 'owner' THEN 0 ELSE 1 END, hm.joined_at
    `, household.id);
    const accessRows = await db.all(`
      SELECT ar.id, ar.requester_id AS "requesterId", ar.target_id AS "targetId", ar.status,
        ar.created_at AS "createdAt", ar.responded_at AS "respondedAt",
        requester.name AS "requesterName", target.name AS "targetName"
      FROM ledger_access_requests ar
      JOIN users requester ON requester.id = ar.requester_id
      JOIN users target ON target.id = ar.target_id
      WHERE ar.household_id = ?
      ORDER BY ar.created_at DESC, ar.id DESC
    `, household.id);
    const accessFor = (memberId) => {
      const outgoing = accessRows.find((request) => Number(request.requesterId) === Number(userId) && Number(request.targetId) === Number(memberId));
      const incoming = accessRows.find((request) => Number(request.requesterId) === Number(memberId) && Number(request.targetId) === Number(userId));
      const compact = (request) => request ? { id: Number(request.id), status: request.status, createdAt: request.createdAt } : null;
      return {
        outgoing: compact(outgoing),
        incoming: compact(incoming),
        canView: outgoing?.status === 'approved',
        canBeViewedBy: incoming?.status === 'approved',
      };
    };
    const compactRequest = (request) => ({
      id: Number(request.id),
      requesterId: Number(request.requesterId),
      targetId: Number(request.targetId),
      status: request.status,
      createdAt: request.createdAt,
      respondedAt: request.respondedAt,
      requesterName: request.requesterName,
      targetName: request.targetName,
    });
    const auditRows = await db.all(`
      SELECT id, household_id AS "householdId", actor_id AS "actorId", actor_name AS "actorName",
        target_id AS "targetId", action, detail, created_at AS "createdAt"
      FROM audit_logs
      WHERE household_id = ? OR target_id = ?
      ORDER BY id DESC LIMIT 20
    `, household.id, userId);
    return {
      ...household,
      id: Number(household.id),
      inviteCode: household.role === 'owner' ? household.inviteCode : null,
      members: members.map((member) => ({ ...member, id: Number(member.id), access: accessFor(member.id) })),
      accessRequests: {
        incoming: accessRows.filter((request) => Number(request.targetId) === Number(userId)).map(compactRequest),
        outgoing: accessRows.filter((request) => Number(request.requesterId) === Number(userId)).map(compactRequest),
      },
      auditLogs: auditRows.map((row) => ({
        id: Number(row.id),
        householdId: row.householdId === null ? null : Number(row.householdId),
        actorId: row.actorId === null ? null : Number(row.actorId),
        actorName: row.actorName,
        targetId: row.targetId === null ? null : Number(row.targetId),
        action: row.action,
        detail: row.detail,
        createdAt: row.createdAt,
      })),
    };
  }

  function pruneLimiter(map) {
    if (map.size < 2000) return;
    const now = Date.now();
    for (const [key, item] of map.entries()) {
      if (item.until <= now) map.delete(key);
    }
  }

  function checkRateLimit(map, key, limit) {
    pruneLimiter(map);
    const attempt = map.get(key);
    const now = Date.now();
    if (attempt && attempt.until > now && attempt.count >= limit) return false;
    if (!attempt || attempt.until <= now) map.set(key, { count: 0, until: now + authLimiterWindow });
    return true;
  }

  function incrementRateLimit(map, key) {
    const now = Date.now();
    const attempt = map.get(key);
    if (!attempt || attempt.until <= now) {
      map.set(key, { count: 1, until: now + authLimiterWindow });
    } else {
      attempt.count += 1;
      map.set(key, attempt);
    }
  }

  function authAttemptKey(req) {
    const ip = req.ip || 'unknown';
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase().slice(0, 120) : '_';
    return `${ip}:${email || '_'}`;
  }

  function rateLimitAuth(req, res, next) {
    const ip = req.ip || 'unknown';
    if (!checkRateLimit(loginAttempts, authAttemptKey(req), 10) || !checkRateLimit(ipAuthAttempts, ip, 30)) {
      return res.status(429).json({ error: '尝试次数过多，请 15 分钟后再试。' });
    }
    return next();
  }

  function rateLimitRegister(req, res, next) {
    const ip = req.ip || 'unknown';
    if (!checkRateLimit(registerAttempts, ip, 10)) {
      return res.status(429).json({ error: '注册请求过于频繁，请 15 分钟后再试。' });
    }
    incrementRateLimit(registerAttempts, ip);
    return next();
  }

  function rateLimitComments(req, res, next) {
    const key = `${req.ip || 'unknown'}:${req.user?.id || 0}`;
    if (!checkRateLimit(commentAttempts, key, 30)) {
      return res.status(429).json({ error: '点评发布过于频繁，请稍后再试。' });
    }
    incrementRateLimit(commentAttempts, key);
    return next();
  }

  function rateLimitGuest(req, res, next) {
    const key = req.ip || 'unknown';
    if (!checkRateLimit(guestAttempts, key, 20)) {
      return res.status(429).json({ error: '游客创建过于频繁，请稍后再试。' });
    }
    incrementRateLimit(guestAttempts, key);
    return next();
  }

  function rateLimitJoin(req, res, next) {
    const key = `${req.ip || 'unknown'}:${req.user?.id || 0}`;
    if (!checkRateLimit(joinAttempts, key, 20)) {
      return res.status(429).json({ error: '尝试加入次数过多，请 15 分钟后再试。' });
    }
    incrementRateLimit(joinAttempts, key);
    return next();
  }

  function recordFailedAuth(req) {
    incrementRateLimit(loginAttempts, authAttemptKey(req));
    incrementRateLimit(ipAuthAttempts, req.ip || 'unknown');
  }

  function accountAttemptKey(req) {
    return `${req.ip || 'unknown'}:${req.user?.id || 0}`;
  }

  function rateLimitAccount(req, res, next) {
    if (!checkRateLimit(accountAttempts, accountAttemptKey(req), 10)) {
      return res.status(429).json({ error: '账户安全操作过于频繁，请 15 分钟后再试。' });
    }
    return next();
  }

  function rateLimitAccessRequest(req, res, next) {
    const key = `${req.ip || 'unknown'}:${req.user?.id || 0}`;
    if (!checkRateLimit(accessRequestAttempts, key, 30)) {
      return res.status(429).json({ error: '访问申请过于频繁，请稍后再试。' });
    }
    incrementRateLimit(accessRequestAttempts, key);
    return next();
  }

  function maxAllowedTransactionDate() {
    if (allowLocalSqlite) {
      const now = new Date();
      return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    }
    // Cloud deployments often run in UTC; allow up to UTC+14 so users east of UTC are never blocked just after midnight
    return new Date(Date.now() + 14 * 60 * 60 * 1000).toISOString().slice(0, 10);
  }

  app.get('/api/config', (_req, res) => res.json({ demoMode }));

  app.get('/api/health', async (_req, res) => {
    try {
      await db.get('SELECT 1 AS ok');
      return res.json({ ok: true, database: 'ok' });
    } catch {
      return res.status(503).json({ ok: false, database: 'unavailable' });
    }
  });

  app.get('/api/session', async (req, res) => {
    const token = cookieValue(req.headers.cookie, sessionCookie);
    const session = await db.get('SELECT user_id AS "userId", expires_at AS "expiresAt" FROM sessions WHERE token_hash = ?', hashSessionToken(token));
    if (!session || session.expiresAt <= Date.now()) return res.status(401).json({ error: '请先登录。' });
    const user = await db.get(`
      SELECT id, name, email, profile_type AS "profileType", is_guest AS "isGuest",
        onboarding_done AS "onboardingDone",
        CASE WHEN recovery_hash IS NULL THEN 0 ELSE 1 END AS "hasRecoveryKey"
      FROM users WHERE id = ?
    `, session.userId);
    if (!user) return res.status(401).json({ error: '请先登录。' });
    return res.json({ user: publicUser(user), household: await householdDetails(Number(user.id)), demoMode });
  });

  app.post('/api/auth/register', rateLimitRegister, async (req, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const profileType = typeof req.body?.profileType === 'string' && profileTypes[req.body.profileType] ? req.body.profileType : '';
    if (name.length < 2 || name.length > 32) return res.status(400).json({ error: '昵称需为 2 到 32 个字。' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return res.status(400).json({ error: '请输入有效邮箱。' });
    if (!passwordPolicy.test(password)) return res.status(400).json({ error: '密码需为 8 到 72 位，并包含字母和数字。' });
    if (!profileType) return res.status(400).json({ error: '请选择适合你的记账身份。' });

    const salt = randomBytes(16).toString('hex');
    const passwordHash = (await scrypt(password, salt, 64)).toString('hex');
    const recoveryKey = generateRecoveryKey();
    const recoverySalt = randomBytes(16).toString('hex');
    const recoveryHash = (await scrypt(normalizeRecoveryKey(recoveryKey), recoverySalt, 64)).toString('hex');
    try {
      const result = await db.run(
        'INSERT INTO users (name, email, password_hash, password_salt, recovery_hash, recovery_salt, profile_type) VALUES (?, ?, ?, ?, ?, ?, ?)',
        name, email, passwordHash, salt, recoveryHash, recoverySalt, profileType,
      );
      const user = { id: Number(result.lastInsertRowid), name, email, profileType, onboardingDone: false, needsRecoveryKey: false };
      await setSession(res, user.id);
      loginAttempts.delete(authAttemptKey(req));
      return res.status(201).json({ user, recoveryKey });
    } catch (error) {
      if (error.code === '23505' || error.message.includes('UNIQUE constraint failed: users.email')) {
        return res.status(409).json({ error: '该邮箱已注册。' });
      }
      return res.status(500).json({ error: '暂时无法创建账户，请稍后再试。' });
    }
  });

  app.post('/api/auth/login', rateLimitAuth, async (req, res) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const row = await db.get(`
      SELECT id, name, email, profile_type AS "profileType", is_guest AS "isGuest",
        onboarding_done AS "onboardingDone",
        CASE WHEN recovery_hash IS NULL THEN 0 ELSE 1 END AS "hasRecoveryKey",
        password_hash, password_salt
      FROM users WHERE lower(email) = ?
    `, email);
    const valid = await verifyScrypt(password, row?.password_salt ?? '0'.repeat(32), row?.password_hash ?? '0'.repeat(128));
    if (!row || !valid) {
      recordFailedAuth(req);
      return res.status(401).json({ error: '邮箱或密码不正确。' });
    }
    loginAttempts.delete(authAttemptKey(req));
    await setSession(res, row.id);
    return res.json({ user: publicUser(row) });
  });

  app.post('/api/auth/reset-password', rateLimitAuth, async (req, res) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const recoveryKey = normalizeRecoveryKey(req.body?.recoveryKey);
    const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: '请输入有效的注册邮箱。' });
    if (recoveryKey.length < 12) return res.status(400).json({ error: '请输入有效的 16 位安全恢复密钥。' });
    if (!passwordPolicy.test(newPassword)) {
      return res.status(400).json({ error: '新密码需为 8 到 72 位，并包含字母和数字。' });
    }

    const row = await db.get(
      'SELECT id, is_guest AS "isGuest", recovery_hash, recovery_salt FROM users WHERE lower(email) = ?',
      email,
    );
    const verified = await verifyScrypt(recoveryKey, row?.recovery_salt ?? '0'.repeat(32), row?.recovery_hash ?? '0'.repeat(128));
    const valid = Boolean(row && !row.isGuest && row.recovery_hash && verified);
    if (!valid) {
      recordFailedAuth(req);
      return res.status(401).json({ error: '邮箱或安全恢复密钥不正确，或该账户尚未设置恢复密钥。' });
    }

    const newSalt = randomBytes(16).toString('hex');
    const newPasswordHash = (await scrypt(newPassword, newSalt, 64)).toString('hex');
    const nextRecoveryKey = generateRecoveryKey();
    const nextRecoverySalt = randomBytes(16).toString('hex');
    const nextRecoveryHash = (await scrypt(normalizeRecoveryKey(nextRecoveryKey), nextRecoverySalt, 64)).toString('hex');

    await db.transaction(async (transaction) => {
      await transaction.run(
        'UPDATE users SET password_hash = ?, password_salt = ?, recovery_hash = ?, recovery_salt = ? WHERE id = ?',
        newPasswordHash, newSalt, nextRecoveryHash, nextRecoverySalt, row.id,
      );
      await transaction.run('DELETE FROM sessions WHERE user_id = ?', row.id);
    });
    loginAttempts.delete(authAttemptKey(req));
    return res.json({ ok: true, recoveryKey: nextRecoveryKey });
  });

  app.post('/api/auth/demo', async (req, res) => {
    if (!demoMode) return res.status(404).json({ error: '找不到演示账户。' });
    const user = await db.get('SELECT id, name, email, profile_type AS "profileType", is_guest AS "isGuest" FROM users WHERE email = ?', 'demo@fencun.local');
    if (!user) return res.status(404).json({ error: '找不到演示账户。' });
    await setSession(res, user.id);
    return res.json({ user: publicUser(user) });
  });

  app.post('/api/auth/guest', rateLimitGuest, async (_req, res) => {
    await cleanupStaleGuests();
    const name = '游客';
    const email = `guest-${randomBytes(10).toString('hex')}@fencun.local`;
    const salt = randomBytes(16).toString('hex');
    const passwordHash = randomBytes(64).toString('hex');
    try {
      const result = await db.run(`
        INSERT INTO users (name, email, password_hash, password_salt, profile_type, is_guest)
        VALUES (?, ?, ?, ?, ?, ?)
      `, name, email, passwordHash, salt, 'student', true);
      const user = { id: Number(result.lastInsertRowid), name, email, profileType: 'student', isGuest: true };
      await setSession(res, user.id);
      return res.status(201).json({ user });
    } catch {
      return res.status(500).json({ error: '游客模式暂时无法启动，请稍后再试。' });
    }
  });

  app.post('/api/auth/logout', async (req, res) => {
    await clearSession(req, res);
    return res.status(204).end();
  });

  app.patch('/api/account/profile', requireUser, requireRegisteredUser, rateLimitAccount, async (req, res) => {
    incrementRateLimit(accountAttempts, accountAttemptKey(req));
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const profileType = typeof req.body?.profileType === 'string' && profileTypes[req.body.profileType] ? req.body.profileType : '';
    if (name.length < 2 || name.length > 32) return res.status(400).json({ error: '昵称需为 2 到 32 个字。' });
    if (!profileType) return res.status(400).json({ error: '请选择有效的记账身份。' });
    await db.run('UPDATE users SET name = ?, profile_type = ? WHERE id = ?', name, profileType, req.user.id);
    const updated = await db.get(`
      SELECT id, name, email, profile_type AS "profileType", is_guest AS "isGuest",
        onboarding_done AS "onboardingDone",
        CASE WHEN recovery_hash IS NULL THEN 0 ELSE 1 END AS "hasRecoveryKey"
      FROM users WHERE id = ?
    `, req.user.id);
    return res.json({ user: publicUser(updated) });
  });

  app.post('/api/account/onboarding', requireUser, async (req, res) => {
    await db.run('UPDATE users SET onboarding_done = TRUE WHERE id = ?', req.user.id);
    return res.json({ ok: true });
  });

  app.post('/api/account/password', requireUser, requireRegisteredUser, rateLimitAccount, async (req, res) => {
    const currentPassword = typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';
    const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';
    if (!passwordPolicy.test(newPassword)) {
      return res.status(400).json({ error: '新密码需为 8 到 72 位，并包含字母和数字。' });
    }
    const row = await db.get('SELECT password_hash, password_salt FROM users WHERE id = ?', req.user.id);
    if (!row) return res.status(401).json({ error: '登录已失效。' });
    if (!(await verifyScrypt(currentPassword, row.password_salt, row.password_hash))) {
      incrementRateLimit(accountAttempts, accountAttemptKey(req));
      return res.status(401).json({ error: '当前密码不正确。' });
    }
    accountAttempts.delete(accountAttemptKey(req));
    const salt = randomBytes(16).toString('hex');
    const passwordHash = (await scrypt(newPassword, salt, 64)).toString('hex');
    const currentToken = cookieValue(req.headers.cookie, sessionCookie);
    await db.run('UPDATE users SET password_hash = ?, password_salt = ? WHERE id = ?', passwordHash, salt, req.user.id);
    if (currentToken) {
      await db.run('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?', req.user.id, hashSessionToken(currentToken));
    }
    return res.json({ ok: true });
  });

  app.post('/api/account/recovery-key', requireUser, requireRegisteredUser, rateLimitAccount, async (req, res) => {
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const row = await db.get('SELECT password_hash, password_salt FROM users WHERE id = ?', req.user.id);
    if (!row) return res.status(401).json({ error: '登录已失效。' });
    if (!(await verifyScrypt(password, row.password_salt, row.password_hash))) {
      incrementRateLimit(accountAttempts, accountAttemptKey(req));
      return res.status(401).json({ error: '当前密码验证失败。' });
    }
    accountAttempts.delete(accountAttemptKey(req));
    const recoveryKey = generateRecoveryKey();
    const recoverySalt = randomBytes(16).toString('hex');
    const recoveryHash = (await scrypt(normalizeRecoveryKey(recoveryKey), recoverySalt, 64)).toString('hex');
    await db.run('UPDATE users SET recovery_hash = ?, recovery_salt = ? WHERE id = ?', recoveryHash, recoverySalt, req.user.id);
    return res.json({ recoveryKey });
  });

  app.delete('/api/account', requireUser, requireRegisteredUser, rateLimitAccount, async (req, res) => {
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const row = await db.get('SELECT password_hash, password_salt FROM users WHERE id = ?', req.user.id);
    if (!row) return res.status(401).json({ error: '登录已失效。' });
    if (!(await verifyScrypt(password, row.password_salt, row.password_hash))) {
      incrementRateLimit(accountAttempts, accountAttemptKey(req));
      return res.status(401).json({ error: '密码验证未通过。' });
    }
    accountAttempts.delete(accountAttemptKey(req));
    const membership = await db.get('SELECT household_id AS "householdId", role FROM household_members WHERE user_id = ?', req.user.id);
    if (membership?.role === 'owner') {
      const countRow = await db.get('SELECT COUNT(*) AS count FROM household_members WHERE household_id = ?', membership.householdId);
      if (Number(countRow?.count || 0) > 1) {
        return res.status(409).json({ error: '你创建了家庭组且仍有其他成员，请先移除其他成员后再注销账户。' });
      }
      await db.run('DELETE FROM households WHERE id = ?', membership.householdId);
    }
    await db.run('DELETE FROM users WHERE id = ?', req.user.id);
    await clearSession(req, res);
    return res.status(204).end();
  });

  app.get('/api/categories', requireUser, requireLedger, (req, res) => res.json(categoriesForProfile(req.ledger.profileType)));

  app.get('/api/household', requireUser, requireRegisteredUser, async (req, res) => res.json({ household: await householdDetails(req.user.id) }));

  app.post('/api/household', requireUser, requireRegisteredUser, async (req, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    if (name.length < 2 || name.length > 40) return res.status(400).json({ error: '家庭组名称需为 2 到 40 个字。' });
    if (await db.get('SELECT household_id FROM household_members WHERE user_id = ?', req.user.id)) {
      return res.status(409).json({ error: '你已经属于一个家庭组。' });
    }
    try {
      let householdId;
      await db.transaction(async (transaction) => {
        const inviteCode = randomBytes(5).toString('hex').toUpperCase();
        const created = await transaction.run(
          'INSERT INTO households (name, invite_code, created_by) VALUES (?, ?, ?)', name, inviteCode, req.user.id,
        );
        householdId = Number(created.lastInsertRowid);
        await transaction.run(
          'INSERT INTO household_members (household_id, user_id, role) VALUES (?, ?, ?)', householdId, req.user.id, 'owner',
        );
      });
      await recordAudit({ householdId, actorId: req.user.id, actorName: req.user.name, action: 'household.create', detail: name });
      return res.status(201).json({ household: await householdDetails(req.user.id) });
    } catch {
      return res.status(500).json({ error: '家庭组暂时无法创建，请稍后再试。' });
    }
  });

  app.post('/api/household/join', requireUser, requireRegisteredUser, rateLimitJoin, async (req, res) => {
    const inviteCode = typeof req.body?.inviteCode === 'string' ? req.body.inviteCode.trim().toUpperCase() : '';
    if (!/^[A-F0-9]{10}$/.test(inviteCode)) return res.status(400).json({ error: '请输入 10 位家庭邀请码。' });
    const existing = await db.get('SELECT household_id FROM household_members WHERE user_id = ?', req.user.id);
    if (existing) return res.status(409).json({ error: '你已经属于一个家庭组。' });
    const household = await db.get('SELECT id, name FROM households WHERE invite_code = ?', inviteCode);
    if (!household) return res.status(404).json({ error: '邀请码无效，请向家庭组创建者确认。' });
    try {
      await db.transaction(async (transaction) => {
        await transaction.run(
          'INSERT INTO household_members (household_id, user_id, role) VALUES (?, ?, ?)', Number(household.id), req.user.id, 'member',
        );
      });
      await recordAudit({ householdId: Number(household.id), actorId: req.user.id, actorName: req.user.name, action: 'household.join', detail: household.name });
      return res.status(200).json({ household: await householdDetails(req.user.id) });
    } catch {
      return res.status(409).json({ error: '加入家庭组失败，请刷新页面后重试。' });
    }
  });

  app.delete('/api/household/leave', requireUser, requireRegisteredUser, async (req, res) => {
    const membership = await db.get('SELECT household_id AS "householdId", role FROM household_members WHERE user_id = ?', req.user.id);
    if (!membership) return res.status(404).json({ error: '你当前没有加入家庭组。' });
    if (membership.role === 'owner') return res.status(409).json({ error: '创建者不能直接退出，以免家庭账本失去管理员。' });
    await db.run('DELETE FROM ledger_access_requests WHERE household_id = ? AND (requester_id = ? OR target_id = ?)', membership.householdId, req.user.id, req.user.id);
    await db.run('DELETE FROM household_members WHERE household_id = ? AND user_id = ?', membership.householdId, req.user.id);
    await recordAudit({ householdId: Number(membership.householdId), actorId: req.user.id, actorName: req.user.name, action: 'household.leave' });
    return res.status(204).end();
  });

  app.post('/api/household/invite-code', requireUser, requireRegisteredUser, async (req, res) => {
    const membership = await db.get('SELECT household_id AS "householdId", role FROM household_members WHERE user_id = ?', req.user.id);
    if (!membership) return res.status(404).json({ error: '你当前没有加入家庭组。' });
    if (membership.role !== 'owner') return res.status(403).json({ error: '只有家庭组创建者可以更换邀请码。' });
    const inviteCode = randomBytes(5).toString('hex').toUpperCase();
    await db.run('UPDATE households SET invite_code = ? WHERE id = ?', inviteCode, membership.householdId);
    await recordAudit({ householdId: Number(membership.householdId), actorId: req.user.id, actorName: req.user.name, action: 'household.invite_rotate' });
    return res.json({ household: await householdDetails(req.user.id) });
  });

  app.delete('/api/household/members/:userId', requireUser, requireRegisteredUser, async (req, res) => {
    const membership = await db.get('SELECT household_id AS "householdId", role FROM household_members WHERE user_id = ?', req.user.id);
    if (!membership) return res.status(404).json({ error: '你当前没有加入家庭组。' });
    if (membership.role !== 'owner') return res.status(403).json({ error: '只有家庭组创建者可以移除成员。' });
    const memberId = Number(req.params.userId);
    if (!Number.isSafeInteger(memberId) || memberId < 1 || memberId === req.user.id) {
      return res.status(400).json({ error: '请选择有效的家庭成员。' });
    }
    const targetUser = await db.get('SELECT name FROM users WHERE id = ?', memberId);
    const removed = await db.run(
      "DELETE FROM household_members WHERE household_id = ? AND user_id = ? AND role = 'member'",
      membership.householdId, memberId,
    );
    if (!removed.changes) return res.status(404).json({ error: '找不到可移除的家庭成员。' });
    await db.run('DELETE FROM ledger_access_requests WHERE household_id = ? AND (requester_id = ? OR target_id = ?)', membership.householdId, memberId, memberId);
    await recordAudit({
      householdId: Number(membership.householdId),
      actorId: req.user.id,
      actorName: req.user.name,
      targetId: memberId,
      action: 'household.member_remove',
      detail: targetUser?.name || '',
    });
    return res.json({ household: await householdDetails(req.user.id) });
  });

  app.post('/api/household/access-requests', requireUser, requireRegisteredUser, rateLimitAccessRequest, async (req, res) => {
    const targetId = Number(req.body?.targetUserId);
    if (!Number.isSafeInteger(targetId) || targetId < 1 || targetId === req.user.id) {
      return res.status(400).json({ error: '请选择有效的家庭成员。' });
    }
    const membership = await db.get('SELECT household_id AS "householdId" FROM household_members WHERE user_id = ?', req.user.id);
    if (!membership) return res.status(404).json({ error: '你还没有加入家庭组。' });
    const target = await db.get(
      'SELECT u.id, u.name FROM household_members hm JOIN users u ON u.id = hm.user_id WHERE hm.household_id = ? AND hm.user_id = ?',
      membership.householdId, targetId,
    );
    if (!target) return res.status(404).json({ error: '该用户不是当前家庭组成员。' });
    const existing = await db.get(
      'SELECT id, status FROM ledger_access_requests WHERE household_id = ? AND requester_id = ? AND target_id = ?',
      membership.householdId, req.user.id, targetId,
    );
    if (existing?.status === 'approved') return res.status(409).json({ error: '你已经可以查看该成员的个人账本。' });
    if (existing?.status === 'pending') return res.status(409).json({ error: '访问请求已经发送，请等待对方同意。' });
    if (existing) {
      await db.run("UPDATE ledger_access_requests SET status = 'pending', created_at = CURRENT_TIMESTAMP, responded_at = NULL WHERE id = ?", existing.id);
    } else {
      await db.run(
        'INSERT INTO ledger_access_requests (household_id, requester_id, target_id) VALUES (?, ?, ?)',
        membership.householdId, req.user.id, targetId,
      );
    }
    await recordAudit({
      householdId: Number(membership.householdId),
      actorId: req.user.id,
      actorName: req.user.name,
      targetId,
      action: 'access.request',
      detail: target.name,
    });
    return res.status(201).json({ household: await householdDetails(req.user.id) });
  });

  app.patch('/api/household/access-requests/:requestId', requireUser, requireRegisteredUser, async (req, res) => {
    const requestId = Number(req.params.requestId);
    const action = req.body?.action;
    if (!Number.isSafeInteger(requestId) || requestId < 1 || !['approve', 'reject'].includes(action)) {
      return res.status(400).json({ error: '访问请求参数无效。' });
    }
    const membership = await db.get('SELECT household_id AS "householdId" FROM household_members WHERE user_id = ?', req.user.id);
    if (!membership) return res.status(404).json({ error: '你还没有加入家庭组。' });
    const request = await db.get(`
      SELECT ar.id, ar.requester_id AS "requesterId", u.name AS "requesterName"
      FROM ledger_access_requests ar JOIN users u ON u.id = ar.requester_id
      WHERE ar.id = ? AND ar.household_id = ? AND ar.target_id = ? AND ar.status = 'pending'
    `, requestId, membership.householdId, req.user.id);
    if (!request) return res.status(404).json({ error: '访问请求不存在或已经处理。' });
    await db.run(
      'UPDATE ledger_access_requests SET status = ?, responded_at = CURRENT_TIMESTAMP WHERE id = ?',
      action === 'approve' ? 'approved' : 'rejected', requestId,
    );
    await recordAudit({
      householdId: Number(membership.householdId),
      actorId: req.user.id,
      actorName: req.user.name,
      targetId: Number(request.requesterId),
      action: action === 'approve' ? 'access.approve' : 'access.reject',
      detail: request.requesterName,
    });
    return res.json({ household: await householdDetails(req.user.id) });
  });

  app.delete('/api/household/access-requests/:requestId', requireUser, requireRegisteredUser, async (req, res) => {
    const requestId = Number(req.params.requestId);
    if (!Number.isSafeInteger(requestId) || requestId < 1) {
      return res.status(400).json({ error: '访问请求参数无效。' });
    }
    const membership = await db.get('SELECT household_id AS "householdId" FROM household_members WHERE user_id = ?', req.user.id);
    if (!membership) return res.status(404).json({ error: '你还没有加入家庭组。' });
    const existing = await db.get(`
      SELECT ar.id, ar.requester_id AS "requesterId", ar.target_id AS "targetId", ar.status,
        requester.name AS "requesterName", target.name AS "targetName"
      FROM ledger_access_requests ar
      JOIN users requester ON requester.id = ar.requester_id
      JOIN users target ON target.id = ar.target_id
      WHERE ar.id = ? AND ar.household_id = ?
    `, requestId, membership.householdId);
    if (!existing) return res.status(404).json({ error: '访问记录不存在。' });

    const isRequesterCancel = Number(existing.requesterId) === req.user.id && existing.status === 'pending';
    const isTargetRevoke = Number(existing.targetId) === req.user.id && existing.status === 'approved';
    if (!isRequesterCancel && !isTargetRevoke) {
      return res.status(403).json({ error: '你无权执行此授权操作。' });
    }
    await db.run('DELETE FROM ledger_access_requests WHERE id = ?', requestId);
    await recordAudit({
      householdId: Number(membership.householdId),
      actorId: req.user.id,
      actorName: req.user.name,
      targetId: isTargetRevoke ? Number(existing.requesterId) : Number(existing.targetId),
      action: isTargetRevoke ? 'access.revoke' : 'access.cancel',
      detail: isTargetRevoke ? existing.requesterName : existing.targetName,
    });
    return res.json({ household: await householdDetails(req.user.id) });
  });

  app.get('/api/dashboard', requireUser, requireLedger, async (req, res) => {
    const { condition: ledgerCondition, value: ledgerValue } = req.ledger;
    const month = monthKey(req.query.month);
    const [year, monthNumber] = month.split('-').map(Number);
    const previousDate = new Date(Date.UTC(year, monthNumber - 2, 1));
    const nextDate = new Date(Date.UTC(year, monthNumber, 1));
    const previousMonth = `${previousDate.getUTCFullYear()}-${String(previousDate.getUTCMonth() + 1).padStart(2, '0')}`;
    const monthStart = `${month}-01`;
    const nextMonthStart = `${nextDate.getUTCFullYear()}-${String(nextDate.getUTCMonth() + 1).padStart(2, '0')}-01`;
    const daysInMonth = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
    const range = monthRange(month);
    const trendStart = `${range.first}-01`;
    const now = new Date();
    const localToday = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const currentMonthKeyStr = localToday.slice(0, 7);
    const weekAnchor = month === currentMonthKeyStr ? localToday : `${month}-${String(daysInMonth).padStart(2, '0')}`;
    const weeks = weeklyRanges(weekAnchor);
    const weeklyStart = weeks[0].start;
    const weeklyEnd = weeks[weeks.length - 1].end;

    if (req.ledger.readOnly && req.ledger.auditHouseholdId) {
      const viewKey = `${req.user.id}:${req.ledger.ownerUserId}:${month}`;
      const lastLogged = recentViewAudit.get(viewKey) || 0;
      if (Date.now() - lastLogged > 5 * 60 * 1000) {
        recentViewAudit.set(viewKey, Date.now());
        await recordAudit({
          householdId: req.ledger.auditHouseholdId,
          actorId: req.user.id,
          actorName: req.user.name,
          targetId: req.ledger.ownerUserId,
          action: 'member.ledger_view',
          detail: month,
        });
      }
    }

    const [summary, previousSummary, categories, dailyRows, largestExpense, trendRows, weeklyTxRows, recent] = await Promise.all([
      db.get(`
        SELECT
          COALESCE(SUM(CASE WHEN kind = 'expense' THEN amount ELSE 0 END), 0) AS expenses,
          COALESCE(SUM(CASE WHEN kind = 'income' THEN amount ELSE 0 END), 0) AS income,
          COUNT(*) AS count
        FROM transactions WHERE ${ledgerCondition} AND occurred_on >= ? AND occurred_on < ?
      `, ledgerValue, monthStart, nextMonthStart),
      db.get(`
        SELECT
          COALESCE(SUM(CASE WHEN kind = 'expense' THEN amount ELSE 0 END), 0) AS expenses,
          COALESCE(SUM(CASE WHEN kind = 'income' THEN amount ELSE 0 END), 0) AS income
        FROM transactions WHERE ${ledgerCondition} AND occurred_on >= ? AND occurred_on < ?
      `, ledgerValue, `${previousMonth}-01`, monthStart),
      db.all(`
        SELECT category, SUM(amount) AS amount, COUNT(*) AS count
        FROM transactions WHERE ${ledgerCondition} AND kind = 'expense' AND occurred_on >= ? AND occurred_on < ?
        GROUP BY category ORDER BY amount DESC
      `, ledgerValue, monthStart, nextMonthStart),
      db.all(`
        SELECT occurred_on AS date,
          SUM(CASE WHEN kind = 'expense' THEN amount ELSE 0 END) AS expenses,
          SUM(CASE WHEN kind = 'income' THEN amount ELSE 0 END) AS income,
          COUNT(*) AS count
        FROM transactions
        WHERE ${ledgerCondition} AND occurred_on >= ? AND occurred_on < ?
        GROUP BY occurred_on ORDER BY occurred_on
      `, ledgerValue, monthStart, nextMonthStart),
      db.get(`
        SELECT id, category, COALESCE(NULLIF(project, ''), note, '') AS project,
          COALESCE(NULLIF(project, ''), note, '') AS note, amount, occurred_on AS "occurredOn"
        FROM transactions
        WHERE ${ledgerCondition} AND kind = 'expense' AND occurred_on >= ? AND occurred_on < ?
        ORDER BY amount DESC, occurred_on DESC, id DESC LIMIT 1
      `, ledgerValue, monthStart, nextMonthStart),
      db.all(`
        SELECT substr(occurred_on, 1, 7) AS month,
          SUM(CASE WHEN kind = 'expense' THEN amount ELSE 0 END) AS expenses,
          SUM(CASE WHEN kind = 'income' THEN amount ELSE 0 END) AS income
        FROM transactions
        WHERE ${ledgerCondition} AND occurred_on >= ? AND occurred_on < ?
        GROUP BY substr(occurred_on, 1, 7)
      `, ledgerValue, trendStart, nextMonthStart),
      db.all(`
        SELECT occurred_on AS date,
          SUM(CASE WHEN kind = 'expense' THEN amount ELSE 0 END) AS expenses,
          SUM(CASE WHEN kind = 'income' THEN amount ELSE 0 END) AS income
        FROM transactions
        WHERE ${ledgerCondition} AND occurred_on >= ? AND occurred_on <= ?
        GROUP BY occurred_on ORDER BY occurred_on
      `, ledgerValue, weeklyStart, weeklyEnd),
      db.all(`
        SELECT id, kind, amount, category, COALESCE(NULLIF(project, ''), note, '') AS project,
          COALESCE(NULLIF(project, ''), note, '') AS note, occurred_on AS "occurredOn",
          detail_time AS "detailTime", location, content,
          (SELECT name FROM users WHERE users.id = transactions.user_id) AS "createdBy"
        FROM transactions WHERE ${ledgerCondition} AND occurred_on >= ? AND occurred_on < ?
        ORDER BY occurred_on DESC, CASE WHEN COALESCE(detail_time, '') = '' THEN 0 ELSE 1 END ASC, detail_time DESC, id DESC LIMIT 5
      `, ledgerValue, monthStart, nextMonthStart),
    ]);
    const dailyByDate = new Map(dailyRows.map((row) => [row.date, row]));
    const trendByMonth = new Map(trendRows.map((row) => [row.month, row]));
    const weekly = weeks.map((week) => {
      let expenses = 0;
      let income = 0;
      for (const row of weeklyTxRows) {
        if (row.date >= week.start && row.date <= week.end) {
          expenses += Number(row.expenses ?? 0);
          income += Number(row.income ?? 0);
        }
      }
      return { ...week, expenses, income };
    });

    return res.json({
      month,
      summary: {
        expenses: Number(summary.expenses),
        income: Number(summary.income),
        balance: Number(summary.income) - Number(summary.expenses),
        count: Number(summary.count),
      },
      previousMonth,
      previousSummary: {
        expenses: Number(previousSummary.expenses),
        income: Number(previousSummary.income),
        balance: Number(previousSummary.income) - Number(previousSummary.expenses),
      },
      categories: categories.map((row) => ({ ...row, amount: Number(row.amount), count: Number(row.count) })),
      daily: Array.from({ length: daysInMonth }, (_item, index) => {
        const date = `${month}-${String(index + 1).padStart(2, '0')}`;
        const row = dailyByDate.get(date);
        return {
          date,
          day: index + 1,
          expenses: Number(row?.expenses ?? 0),
          income: Number(row?.income ?? 0),
          count: Number(row?.count ?? 0),
        };
      }),
      largestExpense: largestExpense ? {
        ...largestExpense,
        id: Number(largestExpense.id),
        amount: Number(largestExpense.amount),
      } : null,
      trend: range.labels.map(({ key, label }) => {
        const row = trendByMonth.get(key);
        return { month: key, label, expenses: Number(row?.expenses ?? 0), income: Number(row?.income ?? 0) };
      }),
      weekly,
      recent: recent.map((row) => ({ ...row, id: Number(row.id), amount: Number(row.amount) })),
    });
  });

  app.get('/api/patterns', requireUser, requireLedger, async (req, res) => {
    const month = monthKey(req.query.month);
    const [year, monthNumber] = month.split('-').map(Number);
    const daysInMonth = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
    const monthEnd = `${month}-${String(daysInMonth).padStart(2, '0')}`;
    const todayCap = maxAllowedTransactionDate();
    const endDate = monthEnd > todayCap ? todayCap : monthEnd;
    const endObj = new Date(`${endDate}T00:00:00Z`);
    const startObj = new Date(endObj);
    const windowDays = 90;
    startObj.setUTCDate(endObj.getUTCDate() - (windowDays - 1));
    const startDate = formatUtcDate(startObj);

    const rows = await db.all(`
      SELECT kind, amount, category,
        COALESCE(NULLIF(project, ''), note, '') AS project,
        occurred_on AS "occurredOn",
        detail_time AS "detailTime",
        location,
        content
      FROM transactions
      WHERE ${req.ledger.condition} AND occurred_on >= ? AND occurred_on <= ?
      ORDER BY occurred_on DESC, id DESC
    `, req.ledger.value, startDate, endDate);

    return res.json(analyzePatterns(rows, { startDate, endDate, windowDays }));
  });

  app.get('/api/transactions', requireUser, requireLedger, async (req, res) => {
    const month = monthKey(req.query.month);
    const [year, monthNumber] = month.split('-').map(Number);
    const nextDate = new Date(Date.UTC(year, monthNumber, 1));
    const monthStart = `${month}-01`;
    const nextMonthStart = `${nextDate.getUTCFullYear()}-${String(nextDate.getUTCMonth() + 1).padStart(2, '0')}-01`;
    const kind = ['expense', 'income'].includes(req.query.kind) ? req.query.kind : null;
    const query = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 80) : '';
    const conditions = [req.ledger.condition, 'occurred_on >= ?', 'occurred_on < ?'];
    const params = [req.ledger.value, monthStart, nextMonthStart];
    if (kind) {
      conditions.push('kind = ?');
      params.push(kind);
    }
    if (query) {
      const escaped = query.replace(/[\\%_]/g, '\\$&');
      conditions.push("(lower(category) LIKE lower(?) ESCAPE '\\' OR lower(project) LIKE lower(?) ESCAPE '\\' OR lower(detail_time) LIKE lower(?) ESCAPE '\\' OR lower(location) LIKE lower(?) ESCAPE '\\' OR lower(content) LIKE lower(?) ESCAPE '\\')");
      params.push(...Array.from({ length: 5 }, () => `%${escaped}%`));
    }
    const rows = await db.all(`
      SELECT id, kind, amount, category, project, project AS note, occurred_on AS "occurredOn",
        detail_time AS "detailTime", location, content,
        (SELECT name FROM users WHERE users.id = transactions.user_id) AS "createdBy"
      FROM transactions WHERE ${conditions.join(' AND ')}
      ORDER BY occurred_on DESC, CASE WHEN COALESCE(detail_time, '') = '' THEN 0 ELSE 1 END ASC, detail_time DESC, id DESC LIMIT 1000
    `, ...params);
    return res.json({ month, transactions: rows.map((row) => ({
      ...row,
      id: Number(row.id),
      amount: Number(row.amount),
      detailTime: row.detailTime ?? '',
      location: row.location ?? '',
      content: row.content ?? '',
      project: row.project ?? row.note ?? '',
    })) });
  });

  app.post('/api/transactions', requireUser, requireLedger, requireWritableLedger, async (req, res) => {
    const validated = safeTransaction(req.body, { maxDate: maxAllowedTransactionDate() });
    if (validated.error) return res.status(400).json({ error: validated.error });
    const item = validated.value;
    const input = req.body && typeof req.body === 'object' ? req.body : {};
    if (!Object.hasOwn(input, 'location') && req.user.profileType === 'student') item.location = '学校';
    const result = await db.run(`
      INSERT INTO transactions (user_id, household_id, kind, amount, category, project, note, occurred_on, detail_time, location, content)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, req.user.id, req.ledger.householdId, item.kind, item.amount, item.category, item.project, item.note, item.occurredOn,
    item.detailTime, item.location, item.content);
    if (req.ledger.householdId) {
      await recordAudit({
        householdId: req.ledger.householdId,
        actorId: req.user.id,
        actorName: req.user.name,
        action: 'household.tx_create',
        detail: `${item.category} ¥${(item.amount / 100).toFixed(2)}`,
      });
    }
    return res.status(201).json({ id: Number(result.lastInsertRowid), ...item, createdBy: req.user.name });
  });

  app.put('/api/transactions/:id', requireUser, requireLedger, requireWritableLedger, async (req, res) => {
    const transactionId = Number(req.params.id);
    if (!Number.isSafeInteger(transactionId) || transactionId < 1) return res.status(404).json({ error: '找不到这笔记录。' });
    const validated = safeTransaction(req.body, { maxDate: maxAllowedTransactionDate() });
    if (validated.error) return res.status(400).json({ error: validated.error });
    const item = validated.value;
    const existing = await db.get(`
      SELECT detail_time AS "detailTime", location, content
      FROM transactions WHERE id = ? AND ${req.ledger.condition}
    `, transactionId, req.ledger.value);
    if (!existing) return res.status(404).json({ error: '找不到这笔记录。' });
    const input = req.body && typeof req.body === 'object' ? req.body : {};
    if (!Object.hasOwn(input, 'detailTime')) item.detailTime = existing.detailTime ?? '';
    if (!Object.hasOwn(input, 'location')) item.location = existing.location ?? '';
    if (!Object.hasOwn(input, 'content')) item.content = existing.content ?? '';
    const result = await db.run(`
      UPDATE transactions SET kind = ?, amount = ?, category = ?, project = ?, note = ?, occurred_on = ?, detail_time = ?, location = ?, content = ?
      WHERE id = ? AND ${req.ledger.condition}
    `, item.kind, item.amount, item.category, item.project, item.note, item.occurredOn, item.detailTime, item.location, item.content,
    transactionId, req.ledger.value);
    if (result.changes === 0) return res.status(404).json({ error: '找不到这笔记录。' });
    if (req.ledger.householdId) {
      await recordAudit({
        householdId: req.ledger.householdId,
        actorId: req.user.id,
        actorName: req.user.name,
        action: 'household.tx_update',
        detail: `${item.category} ¥${(item.amount / 100).toFixed(2)}`,
      });
    }
    return res.json({ id: transactionId, ...item });
  });

  app.delete('/api/transactions/:id', requireUser, requireLedger, requireWritableLedger, async (req, res) => {
    const transactionId = Number(req.params.id);
    if (!Number.isSafeInteger(transactionId) || transactionId < 1) return res.status(404).json({ error: '找不到这笔记录。' });
    const targetTx = req.ledger.householdId
      ? await db.get(`SELECT category, amount FROM transactions WHERE id = ? AND ${req.ledger.condition}`, transactionId, req.ledger.value)
      : null;
    const result = await db.run(`DELETE FROM transactions WHERE id = ? AND ${req.ledger.condition}`, transactionId, req.ledger.value);
    if (result.changes === 0) return res.status(404).json({ error: '找不到这笔记录。' });
    if (req.ledger.householdId && targetTx) {
      await recordAudit({
        householdId: req.ledger.householdId,
        actorId: req.user.id,
        actorName: req.user.name,
        action: 'household.tx_delete',
        detail: `${targetTx.category} ¥${(Number(targetTx.amount) / 100).toFixed(2)}`,
      });
    }
    return res.status(204).end();
  });

  async function resolveCommentAccess(req) {
    if (req.user.isGuest) return { status: 403, error: '游客模式暂不支持点评功能，请登录后使用。' };
    const membership = await db.get('SELECT household_id AS "householdId" FROM household_members WHERE user_id = ?', req.user.id);
    if (!membership) return { status: 404, error: '你还没有加入家庭组。' };
    const householdId = Number(membership.householdId);
    const scope = req.query.scope || req.body?.scope || 'personal';
    if (scope === 'member') {
      const memberId = Number(req.query.memberId ?? req.body?.memberId);
      if (!Number.isSafeInteger(memberId) || memberId < 1 || memberId === req.user.id) {
        return { status: 400, error: '请选择有效的家庭成员账本。' };
      }
      const access = await db.get(`
        SELECT id FROM ledger_access_requests
        WHERE household_id = ? AND requester_id = ? AND target_id = ? AND status = 'approved'
      `, householdId, req.user.id, memberId);
      if (!access) return { status: 403, error: '获得成员个人账本查看授权后才能查看或点评。' };
      const target = await db.get('SELECT name FROM users WHERE id = ?', memberId);
      return { householdId, targetUserId: memberId, targetName: target?.name || '' };
    }
    return { householdId, targetUserId: req.user.id, targetName: req.user.name };
  }

  function formatCommentRow(row) {
    return {
      id: Number(row.id),
      householdId: Number(row.householdId),
      targetUserId: Number(row.targetUserId),
      authorId: Number(row.authorId),
      authorName: row.authorName,
      parentId: row.parentId === null || row.parentId === undefined ? null : Number(row.parentId),
      replyToUserId: row.replyToUserId === null || row.replyToUserId === undefined ? null : Number(row.replyToUserId),
      replyToName: row.replyToName || '',
      month: row.month,
      content: row.content,
      createdAt: row.createdAt,
    };
  }

  app.get('/api/ledger-comments/unread', requireUser, async (req, res) => {
    if (req.user.isGuest) return res.json({ count: 0, lastSeenCommentId: 0, latest: null });
    const userRow = await db.get('SELECT last_seen_comment_id AS "lastSeenCommentId" FROM users WHERE id = ?', req.user.id);
    const lastSeenCommentId = Number(userRow?.lastSeenCommentId || 0);
    const countRow = await db.get(`
      SELECT COUNT(*) AS count
      FROM ledger_comments
      WHERE (target_user_id = ? OR reply_to_user_id = ?) AND author_id <> ? AND id > ?
    `, req.user.id, req.user.id, req.user.id, lastSeenCommentId);
    const latestRow = await db.get(`
      SELECT id, household_id AS "householdId", target_user_id AS "targetUserId",
        author_id AS "authorId", author_name AS "authorName",
        parent_id AS "parentId", reply_to_user_id AS "replyToUserId", reply_to_name AS "replyToName",
        month, content, created_at AS "createdAt"
      FROM ledger_comments
      WHERE (target_user_id = ? OR reply_to_user_id = ?) AND author_id <> ? AND id > ?
      ORDER BY id DESC LIMIT 1
    `, req.user.id, req.user.id, req.user.id, lastSeenCommentId);
    return res.json({
      count: Number(countRow?.count || 0),
      lastSeenCommentId,
      latest: latestRow ? formatCommentRow(latestRow) : null,
    });
  });

  app.post('/api/ledger-comments/read', requireUser, async (req, res) => {
    if (req.user.isGuest) return res.json({ ok: true, lastSeenCommentId: 0 });
    const maxRow = await db.get(
      'SELECT COALESCE(MAX(id), 0) AS "maxId" FROM ledger_comments WHERE target_user_id = ? OR reply_to_user_id = ?',
      req.user.id,
      req.user.id,
    );
    const currentRow = await db.get('SELECT last_seen_comment_id AS "lastSeenCommentId" FROM users WHERE id = ?', req.user.id);
    const maxId = Number(maxRow?.maxId || 0);
    const requested = Number(req.body?.lastCommentId);
    const candidate = Number.isSafeInteger(requested) && requested > 0 ? Math.min(requested, maxId) : maxId;
    const nextSeen = Math.max(Number(currentRow?.lastSeenCommentId || 0), candidate);
    await db.run('UPDATE users SET last_seen_comment_id = ? WHERE id = ?', nextSeen, req.user.id);
    return res.json({ ok: true, lastSeenCommentId: nextSeen });
  });

  app.get('/api/ledger-comments', requireUser, async (req, res) => {
    const scopeAccess = await resolveCommentAccess(req);
    if (scopeAccess.error) return res.status(scopeAccess.status).json({ error: scopeAccess.error });
    const userRow = await db.get('SELECT last_seen_comment_id AS "lastSeenCommentId" FROM users WHERE id = ?', req.user.id);
    const lastSeenCommentId = Number(userRow?.lastSeenCommentId || 0);
    const monthFilter = typeof req.query.month === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(req.query.month) ? req.query.month : null;
    const rows = monthFilter
      ? await db.all(`
          SELECT id, household_id AS "householdId", target_user_id AS "targetUserId",
            author_id AS "authorId", author_name AS "authorName",
            parent_id AS "parentId", reply_to_user_id AS "replyToUserId", reply_to_name AS "replyToName",
            month, content, created_at AS "createdAt"
          FROM ledger_comments
          WHERE household_id = ? AND target_user_id = ? AND (parent_id IS NOT NULL OR month = ? OR month = 'all')
          ORDER BY id DESC LIMIT 150
        `, scopeAccess.householdId, scopeAccess.targetUserId, monthFilter)
      : await db.all(`
          SELECT id, household_id AS "householdId", target_user_id AS "targetUserId",
            author_id AS "authorId", author_name AS "authorName",
            parent_id AS "parentId", reply_to_user_id AS "replyToUserId", reply_to_name AS "replyToName",
            month, content, created_at AS "createdAt"
          FROM ledger_comments
          WHERE household_id = ? AND target_user_id = ?
          ORDER BY id DESC LIMIT 150
        `, scopeAccess.householdId, scopeAccess.targetUserId);
    return res.json({
      lastSeenCommentId,
      comments: rows.map(formatCommentRow),
    });
  });

  app.post('/api/ledger-comments', requireUser, rateLimitComments, async (req, res) => {
    const scopeAccess = await resolveCommentAccess(req);
    if (scopeAccess.error) return res.status(scopeAccess.status).json({ error: scopeAccess.error });
    const rawContent = typeof req.body?.content === 'string' ? req.body.content.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim() : '';
    if (!rawContent || rawContent.length > 300) {
      return res.status(400).json({ error: '点评内容需为 1 到 300 个字符。' });
    }
    let month = typeof req.body?.month === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(req.body.month) ? req.body.month : 'all';
    let parentId = null;
    let replyToUserId = null;
    let replyToName = '';

    if (req.body?.parentId !== undefined && req.body?.parentId !== null && req.body?.parentId !== '') {
      const requestedParentId = Number(req.body.parentId);
      if (!Number.isSafeInteger(requestedParentId) || requestedParentId < 1) {
        return res.status(400).json({ error: '要回复的点评不存在。' });
      }
      const parentRow = await db.get(`
        SELECT id, parent_id AS "parentId", author_id AS "authorId", author_name AS "authorName", month
        FROM ledger_comments
        WHERE id = ? AND household_id = ? AND target_user_id = ?
      `, requestedParentId, scopeAccess.householdId, scopeAccess.targetUserId);
      if (!parentRow) return res.status(404).json({ error: '要回复的点评不存在。' });
      parentId = parentRow.parentId ? Number(parentRow.parentId) : Number(parentRow.id);
      month = parentRow.month || month;

      const requestedReplyUser = Number(req.body?.replyToUserId);
      if (Number.isSafeInteger(requestedReplyUser) && requestedReplyUser >= 1) {
        const targetMember = await db.get(`
          SELECT u.id, u.name
          FROM household_members hm
          JOIN users u ON u.id = hm.user_id
          WHERE hm.household_id = ? AND u.id = ?
        `, scopeAccess.householdId, requestedReplyUser);
        if (targetMember) {
          replyToUserId = Number(targetMember.id);
          replyToName = targetMember.name;
        }
      }
      if (!replyToUserId) {
        replyToUserId = Number(parentRow.authorId);
        replyToName = parentRow.authorName || '';
      }
    }

    const result = await db.run(`
      INSERT INTO ledger_comments (household_id, target_user_id, author_id, author_name, parent_id, reply_to_user_id, reply_to_name, month, content)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, scopeAccess.householdId, scopeAccess.targetUserId, req.user.id, req.user.name, parentId, replyToUserId, replyToName, month, rawContent);
    if (scopeAccess.targetUserId !== req.user.id || (replyToUserId && replyToUserId !== req.user.id)) {
      await recordAudit({
        householdId: scopeAccess.householdId,
        actorId: req.user.id,
        actorName: req.user.name,
        targetId: replyToUserId && replyToUserId !== req.user.id ? replyToUserId : scopeAccess.targetUserId,
        action: parentId ? 'ledger.comment_reply' : 'ledger.comment',
        detail: `${scopeAccess.targetName} (${month})`,
      });
    }
    const inserted = await db.get(`
      SELECT id, household_id AS "householdId", target_user_id AS "targetUserId",
        author_id AS "authorId", author_name AS "authorName",
        parent_id AS "parentId", reply_to_user_id AS "replyToUserId", reply_to_name AS "replyToName",
        month, content, created_at AS "createdAt"
      FROM ledger_comments WHERE id = ?
    `, Number(result.lastInsertRowid));
    return res.status(201).json({
      comment: formatCommentRow(inserted),
    });
  });

  app.delete('/api/ledger-comments/:commentId', requireUser, requireRegisteredUser, async (req, res) => {
    const commentId = Number(req.params.commentId);
    if (!Number.isSafeInteger(commentId) || commentId < 1) return res.status(404).json({ error: '点评不存在。' });
    const row = await db.get('SELECT id, target_user_id AS "targetUserId", author_id AS "authorId" FROM ledger_comments WHERE id = ?', commentId);
    if (!row) return res.status(404).json({ error: '点评不存在。' });
    if (Number(row.authorId) !== req.user.id && Number(row.targetUserId) !== req.user.id) {
      return res.status(403).json({ error: '只能删除自己发表的或自己账本上的点评。' });
    }
    await db.run('DELETE FROM ledger_comments WHERE parent_id = ? OR id = ?', commentId, commentId);
    return res.status(204).end();
  });

  app.get('/api/export.csv', requireUser, requireLedger, async (req, res) => {
    const range = ['all', '7d', 'week', 'month', 'year'].includes(req.query.range) ? req.query.range : 'all';
    const exportConditions = [req.ledger.condition];
    const exportParams = [req.ledger.value];
    const now = new Date();
    const todayDate = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
    if (range === '7d') {
      const start = new Date(todayDate);
      start.setUTCDate(start.getUTCDate() - 6);
      exportConditions.push('occurred_on >= ?', 'occurred_on <= ?');
      exportParams.push(formatUtcDate(start), formatUtcDate(todayDate));
    } else if (range === 'week') {
      const day = todayDate.getUTCDay();
      const diff = day === 0 ? -6 : 1 - day;
      const monday = new Date(todayDate);
      monday.setUTCDate(todayDate.getUTCDate() + diff);
      const sunday = new Date(monday);
      sunday.setUTCDate(monday.getUTCDate() + 6);
      exportConditions.push('occurred_on >= ?', 'occurred_on <= ?');
      exportParams.push(formatUtcDate(monday), formatUtcDate(sunday));
    } else if (range === 'month') {
      const m = monthKey(req.query.month);
      const [y, mn] = m.split('-').map(Number);
      const nextDate = new Date(Date.UTC(y, mn, 1));
      exportConditions.push('occurred_on >= ?', 'occurred_on < ?');
      exportParams.push(`${m}-01`, `${nextDate.getUTCFullYear()}-${String(nextDate.getUTCMonth() + 1).padStart(2, '0')}-01`);
    } else if (range === 'year') {
      const m = typeof req.query.month === 'string' && /^\d{4}/.test(req.query.month) ? req.query.month.slice(0, 4) : String(now.getFullYear());
      const y = Number(m);
      exportConditions.push('occurred_on >= ?', 'occurred_on < ?');
      exportParams.push(`${y}-01-01`, `${y + 1}-01-01`);
    }
    const rows = await db.all(`
      SELECT occurred_on AS "date", kind, category, amount, project, detail_time AS "detailTime", location, content
      FROM transactions WHERE ${exportConditions.join(' AND ')}
      ORDER BY occurred_on DESC, CASE WHEN COALESCE(detail_time, '') = '' THEN 0 ELSE 1 END ASC, detail_time DESC, id DESC
    `, ...exportParams);
    if (req.ledger.readOnly && req.ledger.auditHouseholdId) {
      await recordAudit({
        householdId: req.ledger.auditHouseholdId,
        actorId: req.user.id,
        actorName: req.user.name,
        targetId: req.ledger.ownerUserId,
        action: 'member.ledger_export',
        detail: `${rows.length} 条 (${range})`,
      });
    }
    const escapeCell = (value) => {
      const text = String(value);
      const spreadsheetSafe = /^[\u0000-\u0020\uFEFF]*[=+\-@]/.test(text) ? `'${text}` : text;
      return `"${spreadsheetSafe.replaceAll('"', '""')}"`;
    };
    const lines = [
      ['date', 'time', 'type', 'category', 'amount', 'location', 'project', 'content'].join(','),
      ...rows.map((row) => [
        row.date,
        row.detailTime ?? '',
        row.kind,
        row.category,
        (Number(row.amount) / 100).toFixed(2),
        row.location ?? '',
        row.project ?? '',
        row.content ?? '',
      ].map(escapeCell).join(',')),
    ];
    res.set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="fencun-${range}-${new Date().toISOString().slice(0, 10)}.csv"`,
    });
    return res.send(`\uFEFF${lines.join('\r\n')}`);
  });

  async function importTabularRows(rawRows, req, res) {
    const rows = rawRows.filter((row) => row.some((cell) => String(cell ?? '').trim() !== ''));
    if (rows.length < 2) return res.status(400).json({ error: '文件至少需要一行表头和一条记录。' });
    if (rows.length > 1001) return res.status(400).json({ error: '单次最多导入 1,000 条记录。' });

    const heading = rows[0].map((value) => String(value ?? '').trim().toLowerCase());
    const locate = (...names) => heading.findIndex((value) => names.includes(value));
    const dateIndex = locate('date', '日期');
    const typeIndex = locate('type', 'kind', '类型');
    const categoryIndex = locate('category', '分类');
    const amountIndex = locate('amount', '金额');
    const timeIndex = locate('time', 'detail_time', '具体时间', '时间');
    const locationIndex = locate('location', '地点');
    const contentIndex = locate('content', 'item', '具体内容', '内容');
    const projectIndex = locate('project', '项目');
    const legacyNoteIndex = locate('note', 'description', '备注', '说明');
    const projectValueIndex = projectIndex >= 0 ? projectIndex : legacyNoteIndex;
    if ([dateIndex, typeIndex, categoryIndex, amountIndex].some((index) => index < 0)) {
      return res.status(400).json({ error: '表头需包含 date、type、category、amount；time、location、project、content 均可选。' });
    }

    const validatedRows = [];
    for (let index = 1; index < rows.length; index += 1) {
      const sourceRow = rows[index];
      if (sourceRow.length > heading.length && sourceRow.slice(heading.length).some((cell) => String(cell ?? '').trim() !== '')) {
        return res.status(400).json({ error: `第 ${index + 1} 行列数超出表头。` });
      }
      const row = Array.from({ length: heading.length }, (_, col) => String(sourceRow[col] ?? ''));
      const rawKind = row[typeIndex].trim().toLowerCase();
      const kind = ['expense', '支出'].includes(rawKind) ? 'expense' : ['income', '收入'].includes(rawKind) ? 'income' : '';
      const validated = safeTransaction({
        kind,
        amount: amountFromCsv(row[amountIndex]),
        category: row[categoryIndex].trim(),
        project: projectValueIndex < 0 ? '' : row[projectValueIndex],
        occurredOn: normalizeImportDate(row[dateIndex]),
        detailTime: timeIndex < 0 ? '' : normalizeImportTime(row[timeIndex]),
        location: locationIndex < 0 ? '' : row[locationIndex],
        content: contentIndex < 0 ? '' : row[contentIndex],
      }, { maxDate: maxAllowedTransactionDate() });
      if (validated.error) return res.status(400).json({ error: `第 ${index + 1} 行：${validated.error}` });
      if (locationIndex < 0 && req.user.profileType === 'student') validated.value.location = '学校';
      validatedRows.push(validated.value);
    }

    try {
      await db.transaction(async (transaction) => {
        for (const item of validatedRows) {
          await transaction.run(`
            INSERT INTO transactions (user_id, household_id, kind, amount, category, project, note, occurred_on, detail_time, location, content)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `, req.user.id, req.ledger.householdId, item.kind, item.amount, item.category, item.project, item.note, item.occurredOn,
          item.detailTime, item.location, item.content);
        }
      });
      if (req.ledger.householdId) {
        await recordAudit({
          householdId: req.ledger.householdId,
          actorId: req.user.id,
          actorName: req.user.name,
          action: 'household.tx_import',
          detail: `${validatedRows.length} 条`,
        });
      }
      return res.status(201).json({ imported: validatedRows.length });
    } catch {
      return res.status(500).json({ error: '导入失败，数据未写入。' });
    }
  }

  app.post('/api/import.csv', requireUser, requireLedger, requireWritableLedger, express.text({ type: ['text/csv', 'text/plain'], limit: '2mb' }), async (req, res) => {
    if (typeof req.body !== 'string' || req.body.trim() === '') return res.status(400).json({ error: '请选择非空 CSV 文件。' });
    let rows;
    try {
      rows = parseCsv(req.body.replace(/^\uFEFF/, ''));
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }
    return importTabularRows(rows, req, res);
  });

  app.post('/api/import.xlsx', requireUser, requireLedger, requireWritableLedger, express.raw({ type: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/octet-stream'], limit: '4mb' }), async (req, res) => {
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) return res.status(400).json({ error: '请选择非空 Excel (.xlsx) 文件。' });
    let rows;
    try {
      rows = parseXlsx(req.body);
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }
    return importTabularRows(rows, req, res);
  });

  app.use('/api', (_req, res) => res.status(404).json({ error: '接口不存在。' }));
  app.use(express.static(publicDir, {
    index: 'index.html',
    dotfiles: 'deny',
    maxAge: '1h',
    setHeaders(res, filePath) {
      if (/\.(?:html|css|js)$/i.test(filePath)) {
        res.setHeader('Cache-Control', 'no-cache, must-revalidate');
      }
    },
  }));
  app.use((error, _req, res, _next) => {
    if (error && (error.status ?? 500) >= 500) {
      console.error('Server error:', error?.message || error);
    }
    if (res.headersSent) return;
    const status = error.status ?? 500;
    return res.status(status).json({ error: status === 413 ? '请求内容过大。' : '服务器暂时无法处理请求。' });
  });

  return app;
}
