import {
  BUILTIN_WALLPAPERS,
  FX_MODES,
  MONO_COLORS,
  THEME_PRESETS,
  getThemeConfig,
  initThemeStudio,
  processWallpaperFile,
  resetThemeConfig,
  subscribeThemeChange,
  toggleAppearanceQuick,
  updateThemeConfig,
} from './theme-studio.js';

const query = (selector, parent = document) => parent.querySelector(selector);
const all = (selector) => [...document.querySelectorAll(selector)];
const currency = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dayFormat = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', weekday: 'short' });
const options = {
  expense: ['餐饮', '交通', '居家', '教育', '学习', '日用', '购物', '娱乐', '医疗', '其他'],
  income: ['工资', '生活费', '奖学金', '兼职', '经营收入', '奖金', '退款', '其他'],
};
const categoryIcons = {
  餐饮: 'coffee',
  交通: 'train',
  日用: 'bag',
  居家: 'home',
  教育: 'book',
  购物: 'bag',
  娱乐: 'film',
  医疗: 'pill',
  学习: 'book',
  工资: 'wallet',
  生活费: 'wallet',
  奖学金: 'gift',
  兼职: 'user',
  经营收入: 'trend',
  奖金: 'gift',
  退款: 'arrow-left',
  其他: 'receipt',
};
const state = {
  user: null,
  isGuest: false,
  profileType: 'student',
  household: null,
  memberView: null,
  ledgerScope: 'personal',
  categories: options,
  demo: false,
  month: currentMonth(),
  trendMode: 'month',
  filter: 'all',
  search: '',
  sortKey: 'occurredOn',
  sortDir: 'desc',
  recordsPage: 1,
  recordsPageSize: 10,
  records: [],
  dashboard: null,
  editing: null,
  kind: 'expense',
  recordRequest: 0,
  overviewRequest: 0,
  loadingCount: 0,
  unreadCommentsCount: 0,
  lastNotifiedCommentId: 0,
  lastSeenCommentId: 0,
};
const profileLabels = { student: '学生账本', employee: '上班族账本', family: '家庭账本' };

initThemeStudio();

function setButtonLoading(button, loading) {
  if (!button) return;
  button.disabled = loading;
  button.classList.toggle('is-loading', loading);
}

function setTopbarLoading(active) {
  state.loadingCount = Math.max(0, state.loadingCount + (active ? 1 : -1));
  const bar = query('#topbar-progress');
  if (bar) bar.classList.toggle('is-loading', state.loadingCount > 0);
}

function hideBootLoader() {
  const loader = query('#boot-loader');
  if (loader) loader.hidden = true;
}

function offsetDate(days) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function scoped(path) {
  const [base, queryString = ''] = path.split('?');
  const params = new URLSearchParams(queryString);
  params.set('scope', state.ledgerScope);
  if (state.ledgerScope === 'member' && state.memberView) params.set('memberId', state.memberView.id);
  return `${base}?${params.toString()}`;
}

function currentMonth() {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

function today() {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

const money = (cents) => `¥${currency.format(Number(cents || 0) / 100)}`;

function icon(name, className = 'icon') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', className);
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

async function api(url, init = {}) {
  const response = await fetch(url, { credentials: 'same-origin', ...init });
  if (response.status === 204) return null;
  const isJson = (response.headers.get('content-type') || '').includes('application/json');
  const result = isJson ? await response.json() : await response.text();
  if (!response.ok) throw new Error(isJson && result.error ? result.error : '请求失败。');
  return result;
}

function toast(message, kind = 'success') {
  const element = document.createElement('div');
  element.className = 'toast';
  element.dataset.kind = kind;
  const text = document.createElement('span');
  text.textContent = message;
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'icon-button toast-close';
  close.setAttribute('aria-label', '关闭提示');
  close.append(icon('close'));
  let dismissed = false;
  const dismiss = () => {
    if (dismissed) return;
    dismissed = true;
    element.classList.add('is-leaving');
    window.setTimeout(() => element.remove(), 170);
  };
  close.addEventListener('click', dismiss);
  element.append(text, close);
  query('#toast-region').append(element);
  window.setTimeout(dismiss, 3600);
}

function errorMessage(target, message = '') {
  target.textContent = message;
  target.hidden = !message;
}

function setFieldError(form, selector, fieldName, message = '') {
  const errEl = query(selector, form);
  if (!errEl) return;
  const field = errEl.closest('.field');
  errEl.textContent = message;
  errEl.hidden = !message;
  if (field) field.classList.toggle('has-error', Boolean(message));
}

function clearFormErrors(form, attrName) {
  all(`[${attrName}]`).forEach((el) => {
    if (form.contains(el)) {
      el.textContent = '';
      el.hidden = true;
      el.closest('.field')?.classList.remove('has-error');
    }
  });
}

const dialogPreviousFocus = new WeakMap();

function openModalDialog(dialog, focusTarget = null) {
  if (!dialog) return;
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  if (opener && !dialog.contains(opener)) dialogPreviousFocus.set(dialog, opener);
  if (!dialog.dataset.focusRestoreBound) {
    dialog.dataset.focusRestoreBound = 'true';
    dialog.addEventListener('close', () => {
      const target = dialogPreviousFocus.get(dialog);
      dialogPreviousFocus.delete(dialog);
      if (target && target.isConnected && !target.disabled && !target.closest('[hidden]')) {
        window.requestAnimationFrame(() => target.focus());
      }
    });
  }
  dialog.showModal();
  if (focusTarget) {
    window.requestAnimationFrame(() => {
      const el = typeof focusTarget === 'string' ? query(focusTarget, dialog) : focusTarget;
      if (el && typeof el.focus === 'function') el.focus();
    });
  }
}

function setupTablistKeyboard(containerSelector, tabSelector) {
  const container = typeof containerSelector === 'string' ? query(containerSelector) : containerSelector;
  if (!container) return;
  container.addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const tabs = [...container.querySelectorAll(tabSelector)].filter((tab) => !tab.hidden && !tab.disabled);
    const currentIndex = tabs.indexOf(document.activeElement);
    if (currentIndex < 0 || !tabs.length) return;
    event.preventDefault();
    let nextIndex = currentIndex;
    if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % tabs.length;
    else if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = tabs.length - 1;
    tabs[nextIndex].focus();
    tabs[nextIndex].click();
  });
}

function confirmAction(message, { title = '确认操作', confirmText = '确定', danger = false } = {}) {
  const dialog = query('#confirm-dialog');
  query('#confirm-title').textContent = title;
  query('#confirm-message').textContent = message;
  const okButton = query('#confirm-ok');
  const cancelButton = query('#confirm-cancel');
  okButton.textContent = confirmText;
  okButton.className = `button ${danger ? 'button-danger' : 'button-primary'}`;

  return new Promise((resolve) => {
    const finish = (accepted) => {
      okButton.removeEventListener('click', onOk);
      cancelButton.removeEventListener('click', onCancel);
      dialog.removeEventListener('cancel', onCancel);
      dialog.removeEventListener('click', onBackdrop);
      if (dialog.open) dialog.close();
      resolve(accepted);
    };
    const onOk = () => finish(true);
    const onCancel = () => finish(false);
    const onBackdrop = (event) => {
      if (event.target === dialog) finish(false);
    };
    okButton.addEventListener('click', onOk);
    cancelButton.addEventListener('click', onCancel);
    dialog.addEventListener('cancel', onCancel);
    dialog.addEventListener('click', onBackdrop);
    openModalDialog(dialog, cancelButton);
  });
}

function showChartTooltip(event, text, anchorEl = null) {
  const tooltip = query('#chart-tooltip');
  tooltip.textContent = text;
  tooltip.hidden = false;
  const padding = 12;
  const rect = tooltip.getBoundingClientRect();
  let clientX = event?.clientX;
  let clientY = event?.clientY;
  if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) {
    const targetRect = (anchorEl || event?.currentTarget)?.getBoundingClientRect?.();
    if (targetRect) {
      clientX = targetRect.left + targetRect.width / 2;
      clientY = targetRect.top + 8;
    } else {
      clientX = window.innerWidth / 2;
      clientY = window.innerHeight / 2;
    }
  }
  let x = clientX + 12;
  let y = clientY - rect.height - 10;
  if (x + rect.width + padding > window.innerWidth) x = clientX - rect.width - 12;
  if (y < padding) y = clientY + 14;
  tooltip.style.left = `${Math.max(padding, x)}px`;
  tooltip.style.top = `${Math.max(padding, y)}px`;
}

function hideChartTooltip() {
  const tooltip = query('#chart-tooltip');
  if (tooltip) tooltip.hidden = true;
}

function attachChartTooltip(element, text) {
  element.addEventListener('mouseenter', (event) => showChartTooltip(event, text, element));
  element.addEventListener('mousemove', (event) => showChartTooltip(event, text, element));
  element.addEventListener('mouseleave', hideChartTooltip);
  element.addEventListener('pointerdown', (event) => {
    if (event.pointerType !== 'mouse') {
      event.stopPropagation();
      showChartTooltip(event, text, element);
    }
  });
}

const SAVED_LOGIN_KEY = 'fencun_saved_login_v1';

function readSavedLogin() {
  try {
    const raw = window.localStorage.getItem(SAVED_LOGIN_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.email === 'string' && typeof parsed.password === 'string') {
      return parsed;
    }
  } catch {}
  return null;
}

function saveLoginCredentials(email, password) {
  try {
    window.localStorage.setItem(SAVED_LOGIN_KEY, JSON.stringify({ email, password }));
  } catch {}
}

function clearSavedLogin() {
  try {
    window.localStorage.removeItem(SAVED_LOGIN_KEY);
  } catch {}
}

function applySavedLogin(form) {
  const rememberBox = query('#remember-password', form);
  if (!rememberBox) return;
  const saved = readSavedLogin();
  const emailInput = query('[name="email"]', form);
  const passwordInput = query('[name="password"]', form);
  if (saved) {
    emailInput.value = saved.email;
    passwordInput.value = saved.password;
    rememberBox.checked = true;
  } else {
    passwordInput.value = '';
    rememberBox.checked = false;
  }
}

function setAuthMode(registering) {
  const form = query('#auth-form');
  form.dataset.mode = registering ? 'register' : 'login';
  query('#name-field').hidden = !registering;
  query('#profile-field').hidden = !registering;
  query('#forgot-password-btn').hidden = registering;
  const rememberField = query('#remember-field');
  if (rememberField) rememberField.hidden = registering;
  query('#auth-tab-login').classList.toggle('is-active', !registering);
  query('#auth-tab-login').setAttribute('aria-selected', String(!registering));
  query('#auth-tab-register').classList.toggle('is-active', registering);
  query('#auth-tab-register').setAttribute('aria-selected', String(registering));
  query('#auth-title').textContent = registering ? '注册分寸账本' : '登录分寸账本';
  query('#auth-subtitle').textContent = registering ? '创建账户后可启用个人与家庭共享账本' : '使用已注册的邮箱与密码进入工作台';
  query('#auth-submit').replaceChildren(Object.assign(document.createElement('span'), { textContent: registering ? '创建账户' : '登录' }), icon('chevron'));
  query('#auth-switch-label').textContent = registering ? '已经有账号？' : '还没有账号？';
  query('#auth-switch').textContent = registering ? '返回登录' : '注册新账户';
  const password = query('[name="password"]', form);
  password.autocomplete = registering ? 'new-password' : 'current-password';
  password.placeholder = registering ? '至少 8 位，含字母和数字' : '输入密码';
  if (registering) {
    password.value = '';
  } else {
    applySavedLogin(form);
  }
  clearFormErrors(form, 'data-field-error');
  errorMessage(query('#auth-error'));
}

let activeRecoveryKey = '';
let activeRecoveryEmail = '';

function showRecoveryKeyDialog(recoveryKey, email = '') {
  if (!recoveryKey) return;
  activeRecoveryKey = recoveryKey;
  activeRecoveryEmail = email || state.user?.email || '';
  query('#recovery-key-value').textContent = recoveryKey;
  openModalDialog(query('#recovery-key-dialog'), '#recovery-key-copy');
}

function showAuth() {
  hideBootLoader();
  state.user = null;
  state.isGuest = false;
  state.household = null;
  state.memberView = null;
  clearWorkspaceData();
  query('#workspace').hidden = true;
  query('#auth-screen').hidden = false;
  query('#demo-divider').hidden = !state.demo;
  query('#demo-login').hidden = !state.demo;
  query('#guest-login').hidden = false;
  setAuthMode(false);
}

async function enterWorkspace(user, household = undefined, { suppressOnboarding = false } = {}) {
  hideBootLoader();
  state.user = user;
  state.isGuest = Boolean(user.isGuest);
  state.profileType = user.profileType ?? 'student';
  state.memberView = null;
  state.ledgerScope = 'personal';
  if (state.isGuest) {
    household = null;
  } else if (household === undefined) {
    try {
      household = (await api('/api/household')).household;
    } catch {
      household = null;
    }
  }
  state.household = household;
  clearWorkspaceData();
  query('#auth-screen').hidden = true;
  query('#workspace').hidden = false;
  query('#overview-month').value = state.month;
  query('#analysis-month').value = state.month;
  query('#records-month').value = state.month;
  const date = new Date();
  const hour = date.getHours();
  const greeting = hour < 6 ? '凌晨好' : hour < 12 ? '早上好' : hour < 18 ? '下午好' : '晚上好';
  query('#welcome-title').textContent = `${greeting}，${user.name}`;
  query('#account-name').textContent = user.name;
  query('#account-email').textContent = state.isGuest ? '游客会话 · 当前浏览器' : user.email;
  query('#account-profile').textContent = state.isGuest ? '游客模式 · 学生分类' : profileLabels[state.profileType] ?? profileLabels.student;
  query('#account-avatar').textContent = [...user.name][0] || '账';
  query('#welcome-caption').textContent = state.profileType === 'student'
    ? '当前默认使用学生分类模板，按月统计收支明细。'
    : state.profileType === 'employee'
      ? '当前默认使用上班族分类模板，按月统计收支明细。'
      : '当前默认使用家庭分类模板，可与家庭成员共享记账。';
  query('#household-nav-link').hidden = state.isGuest;
  query('#mobile-household-tab').hidden = state.isGuest;
  query('#account-settings-btn').hidden = state.isGuest;
  query('#mobile-account-btn').hidden = state.isGuest;
  query('#household-ledger-tab').hidden = state.isGuest || !state.household;
  query('#member-ledger-tab').hidden = true;
  all('.ledger-tab').forEach((button) => {
    const selected = button.dataset.scope === state.ledgerScope;
    button.classList.toggle('is-active', selected);
    button.setAttribute('aria-selected', String(selected));
    button.tabIndex = selected ? 0 : -1;
  });
  query('#welcome-date').textContent = `${date.getFullYear()} 年 ${date.getMonth() + 1} 月 ${date.getDate()} 日`;
  query('#today-label').textContent = date.toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'short' });
  syncLedgerUi();
  try {
    state.categories = await api(scoped('/api/categories'));
  } catch {
    state.categories = options;
  }
  await refreshOverview();
  refreshUnreadComments({ announce: true });
  startCommentUnreadPolling();
  if (!suppressOnboarding) maybeStartOnboarding();
}

function clearWorkspaceData() {
  stopCommentUnreadPolling();
  state.dashboard = null;
  state.records = [];
  state.unreadCommentsCount = 0;
  state.lastNotifiedCommentId = 0;
  state.lastSeenCommentId = 0;
  syncUnreadCommentIndicators(0);
  state.overviewRequest += 1;
  state.recordRequest += 1;
  hideChartTooltip();
  query('#stat-expenses').textContent = '—';
  query('#stat-income').textContent = '—';
  query('#stat-balance').textContent = '—';
  query('#stat-balance').classList.remove('amount-expense', 'amount-income');
  query('#stat-expense-count').textContent = '0 笔记录';
  query('#chart-month-total').textContent = '';
  query('#budget-spent-small').textContent = '¥0.00';
  query('#budget-progress-small').style.width = '0%';
  query('#budget-caption-small').textContent = '记录收入后显示收支比例';
  query('#nav-count').textContent = '0';
  for (const selector of ['#trend-chart', '#category-list', '#recent-list', '#daily-analysis-chart', '#month-comparison', '#analysis-category-list', '#largest-expense', '#pattern-weekday-chart', '#pattern-period-chart', '#pattern-habits-list', '#pattern-insights-list']) {
    query(selector).replaceChildren();
  }
  for (const selector of ['#analysis-change-value', '#analysis-average-value', '#analysis-saving-value', '#analysis-days-value', '#pattern-rhythm-value', '#pattern-period-value', '#pattern-location-value', '#pattern-ticket-value']) {
    query(selector).textContent = '—';
  }
  for (const selector of ['#analysis-change-note', '#analysis-average-note', '#analysis-saving-note', '#analysis-days-note', '#analysis-day-caption']) {
    query(selector).textContent = '';
  }
  all('.insight-card').forEach((card) => { card.dataset.state = 'neutral'; });
  query('#records-body').replaceChildren();
  query('.records-table').hidden = true;
  query('#record-count').textContent = '共 0 条记录';
  query('#records-empty').hidden = false;
  query('#overview-view').hidden = false;
  query('#analysis-view').hidden = true;
  query('#transactions-view').hidden = true;
  query('#household-view').hidden = true;
  query('#breadcrumb-current').textContent = '总览';
  query('#member-ledger-tab').hidden = true;
  query('#quick-add').hidden = false;
  query('#import-button').hidden = false;
  query('[data-empty-add]').hidden = false;
  all('[data-view]').forEach((button) => {
    if (button.classList.contains('nav-link') || button.classList.contains('mobile-tab')) {
      button.classList.toggle('is-active', button.dataset.view === 'overview');
    }
  });
}

function syncContextBanner() {
  const banner = query('#context-banner');
  const text = query('#context-banner-text');
  const action = query('#context-banner-action');
  if (state.ledgerScope === 'member' && state.memberView) {
    banner.hidden = false;
    banner.dataset.tone = 'info';
    text.textContent = `正在以只读模式查看「${state.memberView.name}」的个人账本（支持浏览与导出 CSV）`;
    action.hidden = false;
    action.textContent = '返回个人账本';
    action.dataset.bannerAction = 'return-personal';
  } else if (state.isGuest) {
    banner.hidden = false;
    banner.dataset.tone = 'warning';
    text.textContent = '当前为游客体验模式 · 数据保存在当前临时会话中，建议注册或及时导出 CSV 备份';
    action.hidden = false;
    action.textContent = '导出 CSV';
    action.dataset.bannerAction = 'export-csv';
  } else if (state.user?.needsRecoveryKey && state.ledgerScope === 'personal') {
    banner.hidden = false;
    banner.dataset.tone = 'warning';
    text.textContent = '尚未生成 16 位安全恢复密钥，建议立即设置以便忘记密码时自服务重设';
    action.hidden = false;
    action.textContent = '立即生成';
    action.dataset.bannerAction = 'setup-recovery';
  } else {
    banner.hidden = true;
    action.hidden = true;
  }
}

function syncLedgerUi() {
  const readOnly = state.ledgerScope === 'member';
  query('#quick-add').hidden = readOnly;
  query('#import-button').hidden = readOnly;
  query('[data-empty-add]').hidden = readOnly;
  const memberTab = query('#member-ledger-tab');
  memberTab.hidden = !state.memberView;
  memberTab.textContent = state.memberView ? `${state.memberView.name}的账本` : '成员账本';
  all('.ledger-tab').forEach((button) => {
    const selected = button.dataset.scope === state.ledgerScope;
    button.classList.toggle('is-active', selected);
    button.setAttribute('aria-selected', String(selected));
    button.tabIndex = selected ? 0 : -1;
  });
  syncContextBanner();
}

const numberAnimHandles = new WeakMap();

function animateCurrency(element, targetCents, { signed = false } = {}) {
  const previousHandle = numberAnimHandles.get(element);
  if (previousHandle) window.cancelAnimationFrame(previousHandle);

  const format = (cents) => {
    const rounded = Math.round(cents);
    const prefix = signed && rounded < 0 ? '−' : '';
    return `${prefix}${money(Math.abs(rounded))}`;
  };

  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!getThemeConfig().numberAnim || reduceMotion || targetCents === 0) {
    element.textContent = format(targetCents);
    return;
  }

  const startTime = performance.now();
  const duration = 420;
  const step = (now) => {
    const progress = Math.min(1, (now - startTime) / duration);
    const eased = 1 - (1 - progress) ** 3;
    element.textContent = format(targetCents * eased);
    if (progress < 1) {
      numberAnimHandles.set(element, window.requestAnimationFrame(step));
    } else {
      element.textContent = format(targetCents);
      numberAnimHandles.delete(element);
    }
  };
  numberAnimHandles.set(element, window.requestAnimationFrame(step));
}

function showWorkspaceSkeletons() {
  for (const selector of ['#stat-expenses', '#stat-income', '#stat-balance']) {
    const el = query(selector);
    el.classList.add('is-skeleton');
    el.textContent = '¥0,000.00';
  }
  const makeSkeleton = (lines = 3, tall = false) => {
    const wrap = document.createElement('div');
    wrap.className = 'skeleton-stack';
    for (let i = 0; i < lines; i += 1) {
      const line = document.createElement('div');
      line.className = `skeleton-line${tall && i === 0 ? ' is-tall' : ''}${i === lines - 1 ? ' is-short' : ''}`;
      wrap.append(line);
    }
    return wrap;
  };
  query('#trend-chart').replaceChildren(makeSkeleton(3, true));
  query('#category-list').replaceChildren(makeSkeleton(4));
  query('#recent-list').replaceChildren(makeSkeleton(3));
}

async function refreshOverview() {
  const requestId = ++state.overviewRequest;
  setTopbarLoading(true);
  if (!state.dashboard) showWorkspaceSkeletons();
  try {
    const [dashboard, patterns] = await Promise.all([
      api(scoped(`/api/dashboard?month=${encodeURIComponent(state.month)}`)),
      api(scoped(`/api/patterns?month=${encodeURIComponent(state.month)}`)),
      loadRecords(),
      refreshLedgerComments(),
    ]);
    if (requestId !== state.overviewRequest) return;
    state.dashboard = dashboard;
    for (const selector of ['#stat-expenses', '#stat-income', '#stat-balance']) {
      query(selector).classList.remove('is-skeleton');
    }
    animateCurrency(query('#stat-expenses'), dashboard.summary.expenses);
    animateCurrency(query('#stat-income'), dashboard.summary.income);
    const balance = query('#stat-balance');
    animateCurrency(balance, dashboard.summary.balance, { signed: true });
    balance.classList.toggle('amount-expense', dashboard.summary.balance < 0);
    balance.classList.toggle('amount-income', dashboard.summary.balance > 0);
    query('#stat-expense-count').textContent = `${dashboard.summary.count} 笔记录`;
    renderTrend(dashboard);
    renderCategories(dashboard.categories.slice(0, 6), dashboard.summary.expenses);
    renderRecent(dashboard.recent);
    renderBudget(dashboard.summary.expenses, dashboard.summary.income);
    renderAnalytics(dashboard);
    renderPatterns(patterns);
  } catch (error) {
    if (error.message === '请先登录。') showAuth();
    else if (state.ledgerScope === 'member' && /无权|不在|过期|不存在/.test(error.message)) {
      state.memberView = null;
      state.ledgerScope = 'personal';
      syncLedgerUi();
      toast('成员账本访问权限已失效，已切回个人账本。', 'error');
      await Promise.allSettled([refreshHousehold(), refreshOverview()]);
    } else toast(error.message, 'error');
  } finally {
    setTopbarLoading(false);
  }
}

function svgElement(name, attrs = {}) {
  const element = document.createElementNS('http://www.w3.org/2000/svg', name);
  for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, String(value));
  return element;
}

function shortMoney(cents) {
  const amount = cents / 100;
  if (amount >= 100000) return `${(amount / 100000).toFixed(0)}万`;
  if (amount >= 10000) return `${(amount / 10000).toFixed(0)}k`;
  if (amount >= 1000) return `${(amount / 1000).toFixed(1)}k`;
  return amount.toFixed(0);
}

function renderTrend(dashboard) {
  const root = query('#trend-chart');
  const mode = state.trendMode;
  const isDaily = mode === 'day';
  const isWeekly = mode === 'week';
  const points = isDaily
    ? dashboard.daily.map((item) => ({ ...item, label: `${item.day}日` }))
    : isWeekly
      ? (dashboard.weekly ?? [])
      : dashboard.trend;
  query('#trend-period-caption').textContent = isDaily
    ? '所选月份每日收支'
    : isWeekly
      ? '最近八周的每周收支比较'
      : '最近六个月的收支变化';
  query('#chart-month-total').textContent = isDaily ? dashboard.month : isWeekly ? '近 8 周' : '近 6 个月';
  hideChartTooltip();
  root.replaceChildren();
  if (!points.length) {
    const empty = document.createElement('p');
    empty.className = 'chart-empty';
    empty.textContent = '添加一笔记录即可查看收支走势';
    root.append(empty);
    return;
  }
  const svg = svgElement('svg', {
    class: 'trend-svg',
    viewBox: '0 0 640 172',
    role: 'img',
    'aria-label': isDaily
      ? `${dashboard.month}每日收入和支出趋势图`
      : isWeekly
        ? '最近八周每周收入和支出趋势图'
        : '最近六个月的收入和支出趋势图',
  });
  const maximum = Math.max(1, ...points.flatMap((item) => [item.expenses, item.income])) * 1.12;
  const left = 46;
  const right = 626;
  const top = 14;
  const bottom = 132;
  for (let index = 0; index < 4; index += 1) {
    const y = top + (bottom - top) * index / 3;
    svg.append(svgElement('line', { x1: left, y1: y, x2: right, y2: y, class: 'trend-grid-line' }));
    const label = svgElement('text', { x: left - 8, y: y + 4, 'text-anchor': 'end', class: 'trend-axis-label' });
    label.textContent = shortMoney(maximum * (1 - index / 3));
    svg.append(label);
  }
  const x = (index) => points.length === 1 ? (left + right) / 2 : left + index * (right - left) / (points.length - 1);
  const y = (amount) => bottom - Number(amount) / maximum * (bottom - top);
  const crosshair = svgElement('line', { x1: left, y1: top, x2: left, y2: bottom, class: 'trend-crosshair' });
  svg.append(crosshair);

  const pointEls = { expenses: [], income: [] };
  for (const [key, kind] of [['expenses', 'expense'], ['income', 'income']]) {
    const coords = points.map((item, index) => `${x(index)},${y(item[key])}`);
    if (points.length > 1) {
      const areaCoords = `${x(0)},${bottom} ${coords.join(' ')} ${x(points.length - 1)},${bottom}`;
      svg.append(svgElement('polygon', { points: areaCoords, class: `trend-area-${kind}` }));
    }
    svg.append(svgElement('polyline', { points: coords.join(' '), class: `trend-line-${kind} trend-line-animated` }));
    points.forEach((item, index) => {
      const point = svgElement('circle', { cx: x(index), cy: y(item[key]), r: 3.4, class: `trend-point-${kind}` });
      const title = svgElement('title');
      title.textContent = `${item.label} ${key === 'expenses' ? '支出' : '收入'} ${money(item[key])}`;
      point.append(title);
      pointEls[key].push(point);
      svg.append(point);
    });
  }

  const colStep = points.length > 1 ? (right - left) / (points.length - 1) : (right - left);
  points.forEach((item, index) => {
    const cx = x(index);
    const colStart = index === 0 ? left - 8 : cx - colStep / 2;
    const colEnd = index === points.length - 1 ? right + 8 : cx + colStep / 2;
    const hit = svgElement('rect', {
      x: colStart,
      y: top,
      width: Math.max(8, colEnd - colStart),
      height: bottom - top,
      class: 'trend-hover-col',
    });
    const net = Number(item.income) - Number(item.expenses);
    const netLabel = `${net < 0 ? '−' : net > 0 ? '+' : ''}${money(Math.abs(net))}`;
    const heading = item.rangeLabel || item.label;
    const summaryText = `${heading}\n收入：${money(item.income)}\n支出：${money(item.expenses)}\n净额：${netLabel}`;
    const activate = (event) => {
      crosshair.setAttribute('x1', String(cx));
      crosshair.setAttribute('x2', String(cx));
      crosshair.classList.add('is-visible');
      pointEls.expenses[index]?.classList.add('is-active');
      pointEls.income[index]?.classList.add('is-active');
      showChartTooltip(event, summaryText);
    };
    const deactivate = () => {
      crosshair.classList.remove('is-visible');
      pointEls.expenses[index]?.classList.remove('is-active');
      pointEls.income[index]?.classList.remove('is-active');
      hideChartTooltip();
    };
    hit.addEventListener('mouseenter', activate);
    hit.addEventListener('mousemove', activate);
    hit.addEventListener('mouseleave', deactivate);
    hit.addEventListener('pointerdown', (event) => {
      if (event.pointerType !== 'mouse') {
        event.stopPropagation();
        activate(event);
      }
    });
    svg.append(hit);
  });

  const labelInterval = isDaily && points.length > 12 ? 5 : 1;
  points.forEach((item, index) => {
    if (index % labelInterval !== 0 && index !== points.length - 1) return;
    const label = svgElement('text', { x: x(index), y: 158, 'text-anchor': 'middle', class: 'trend-axis-label' });
    label.textContent = item.label;
    svg.append(label);
  });
  root.append(svg);
}

function renderCategories(items, total) {
  const root = query('#category-list');
  root.replaceChildren();
  query('#category-caption').textContent = items.length ? `本月主要支出 · 共 ${items.length} 项` : '本月主要支出分类';
  if (!items.length) {
    const empty = document.createElement('p');
    empty.className = 'chart-empty';
    empty.textContent = '本月暂无支出记录';
    root.append(empty);
    return;
  }
  for (const [index, item] of items.entries()) {
    const row = document.createElement('div');
    row.className = 'category-row';
    const symbol = document.createElement('span');
    symbol.className = 'category-symbol';
    symbol.append(icon(categoryIcons[item.category] || 'receipt'));
    const details = document.createElement('span');
    details.className = 'category-details';
    const heading = document.createElement('span');
    heading.className = 'category-name-line';
    const name = document.createElement('span');
    name.className = 'category-name';
    name.textContent = item.category;
    const amount = document.createElement('span');
    amount.className = 'category-amount';
    amount.textContent = money(item.amount);
    const track = document.createElement('span');
    track.className = 'category-bar-track';
    track.setAttribute('role', 'img');
    const bar = document.createElement('span');
    bar.className = 'category-bar';
    const percent = total ? item.amount / total * 100 : 0;
    track.setAttribute('aria-label', `${item.category}，占支出 ${percent.toFixed(1)}%`);
    bar.style.width = `${Math.min(100, Math.max(3, percent))}%`;
    track.append(bar);
    heading.append(name, amount);
    details.append(heading, track);
    const share = document.createElement('span');
    share.className = 'category-share';
    share.textContent = index === 0 && percent >= 1 ? `${percent.toFixed(0)}%` : `${percent.toFixed(0)}%`;
    row.append(symbol, details, share);
    root.append(row);
  }
}

function renderBudget(expenses, income) {
  const spent = Number(expenses || 0);
  query('#budget-spent-small').textContent = money(spent);
  const percentage = income > 0 ? spent / income * 100 : 0;
  query('#budget-progress-small').style.width = `${Math.min(100, percentage)}%`;
  query('#budget-caption-small').textContent = income > 0 ? `支出占收入 ${percentage.toFixed(0)}%` : '记录收入后显示收支比例';
}

function renderAnalytics(dashboard) {
  const { summary, previousSummary, daily, categories, largestExpense } = dashboard;
  const expenseDays = daily.filter((item) => item.expenses > 0).length;
  const expenseDelta = summary.expenses - previousSummary.expenses;
  const changeValue = query('#analysis-change-value');
  const changeCard = query('[data-metric="change"]');

  changeCard.dataset.state = expenseDelta < 0 ? 'positive' : expenseDelta > 0 ? 'negative' : 'neutral';
  if (previousSummary.expenses > 0) {
    const percentage = Math.abs(expenseDelta / previousSummary.expenses * 100);
    changeValue.textContent = expenseDelta === 0 ? '持平' : `${expenseDelta < 0 ? '−' : '+'}${percentage.toFixed(1)}%`;
    query('#analysis-change-note').textContent = `${expenseDelta < 0 ? '比上月减少' : expenseDelta > 0 ? '比上月增加' : '与上月持平'} ${money(Math.abs(expenseDelta))}`;
  } else if (summary.expenses > 0) {
    changeValue.textContent = '新基准';
    query('#analysis-change-note').textContent = '上月无支出记录，暂不计算环比';
    changeCard.dataset.state = 'neutral';
  } else {
    changeValue.textContent = '—';
    query('#analysis-change-note').textContent = '本月和上月暂无支出';
    changeCard.dataset.state = 'neutral';
  }

  query('#analysis-average-value').textContent = expenseDays ? money(Math.round(summary.expenses / expenseDays)) : '—';
  query('#analysis-average-note').textContent = expenseDays ? `按 ${expenseDays} 个有支出的日期计算` : '暂无支出记录';
  const savingCard = query('[data-metric="saving"]');
  const savingValue = query('#analysis-saving-value');
  if (summary.income > 0) {
    const savingRate = summary.balance / summary.income * 100;
    savingValue.textContent = `${savingRate.toFixed(1)}%`;
    savingCard.dataset.state = savingRate < 0 ? 'negative' : 'positive';
    query('#analysis-saving-note').textContent = `${summary.balance < 0 ? '超出收入' : '结余'} ${money(Math.abs(summary.balance))}`;
  } else {
    savingValue.textContent = '—';
    savingCard.dataset.state = 'neutral';
    query('#analysis-saving-note').textContent = '记录收入后计算结余率';
  }
  query('#analysis-days-value').textContent = `${expenseDays} 天`;
  query('#analysis-days-note').textContent = `本月共 ${daily.length} 天`;
  query('#analysis-day-caption').textContent = `${daily.reduce((total, item) => total + item.count, 0)} 笔流水 · 支出 ${money(summary.expenses)}`;
  renderDailyAnalysis(daily);
  renderMonthComparison(summary, previousSummary, dashboard.previousMonth);
  renderAnalyticsCategories(categories, summary.expenses);
  renderLargestExpense(largestExpense);
}

function renderPatterns(patterns) {
  if (!patterns) return;
  const { window: win, weekdayRhythm, timePeriods, topLocations, recurringItems, ticketProfile, insights } = patterns;
  query('#patterns-window-caption').textContent = `${win.startDate} 至 ${win.endDate}（共 ${win.expenseCount} 笔支出 · 活跃 ${win.activeDays} 天）`;

  query('#pattern-rhythm-value').textContent = weekdayRhythm.rhythmLabel;
  query('#pattern-rhythm-note').textContent = win.expenseCount
    ? `工作日日均 ${money(weekdayRhythm.weekdayDailyAvg)} · 周末日均 ${money(weekdayRhythm.weekendDailyAvg)}`
    : '工作日与周末对比';

  if (timePeriods.timedCount > 0 && timePeriods.topPeriod) {
    query('#pattern-period-value').textContent = timePeriods.topPeriod.label;
    query('#pattern-period-note').textContent = `${timePeriods.topPeriod.rangeLabel} · 占 ${timePeriods.topPeriod.share}%`;
  } else {
    query('#pattern-period-value').textContent = '待补充时间';
    query('#pattern-period-note').textContent = '记账时填写时间即可识别作息';
  }

  if (topLocations.length > 0) {
    query('#pattern-location-value').textContent = topLocations[0].location;
    query('#pattern-location-note').textContent = `出现 ${topLocations[0].count} 次 · 占总消费 ${topLocations[0].share}%`;
  } else if (recurringItems.length > 0) {
    query('#pattern-location-value').textContent = recurringItems[0].name;
    query('#pattern-location-note').textContent = `复购 ${recurringItems[0].count} 次 · 均价 ${money(recurringItems[0].avgAmount)}`;
  } else {
    query('#pattern-location-value').textContent = '暂无常驻';
    query('#pattern-location-note').textContent = '补充地点或项目后识别习惯';
  }

  if (win.expenseCount > 0) {
    query('#pattern-ticket-value').textContent = money(ticketProfile.avgAmount);
    query('#pattern-ticket-note').textContent = `中位 ${money(ticketProfile.medianAmount)} · ≤¥20 小额占 ${ticketProfile.smallShare}%`;
  } else {
    query('#pattern-ticket-value').textContent = '—';
    query('#pattern-ticket-note').textContent = '中位数与小额占比';
  }

  // 1. Weekday vertical bars
  const weekdayRoot = query('#pattern-weekday-chart');
  weekdayRoot.replaceChildren();
  query('#pattern-weekday-summary').textContent = weekdayRhythm.peakWeekday
    ? `峰值在${weekdayRhythm.peakWeekday.label}（${money(weekdayRhythm.peakWeekday.amount)}）`
    : '周一至周日支出分布';
  if (!win.expenseCount) {
    const empty = document.createElement('p');
    empty.className = 'chart-empty';
    empty.textContent = '近 90 天暂无支出，记录后展示每周消费节律';
    weekdayRoot.append(empty);
  } else {
    const maxWeekdayAmount = Math.max(1, ...weekdayRhythm.series.map((d) => d.amount));
    const barsWrap = document.createElement('div');
    barsWrap.className = 'weekday-bars';
    for (const day of weekdayRhythm.series) {
      const col = document.createElement('div');
      col.className = `weekday-col${day.isWeekend ? ' is-weekend' : ''}`;
      col.title = `${day.label} · ${money(day.amount)}（${day.count} 笔 · 占 ${day.share}%）`;

      const amountTop = document.createElement('span');
      amountTop.className = 'weekday-amount';
      amountTop.textContent = day.amount > 0 ? shortMoney(day.amount) : '0';

      const track = document.createElement('div');
      track.className = 'weekday-track';
      const fill = document.createElement('div');
      fill.className = 'weekday-fill';
      fill.style.height = day.amount > 0 ? `${Math.max(8, Math.round(day.amount / maxWeekdayAmount * 100))}%` : '2%';
      track.append(fill);

      const label = document.createElement('span');
      label.className = 'weekday-label';
      label.textContent = day.label;

      const countSub = document.createElement('span');
      countSub.className = 'weekday-count';
      countSub.textContent = `${day.count}笔`;

      col.append(amountTop, track, label, countSub);
      barsWrap.append(col);
    }
    weekdayRoot.append(barsWrap);
  }

  // 2. Time-of-day lifestyle horizontal bars
  const periodRoot = query('#pattern-period-chart');
  periodRoot.replaceChildren();
  query('#pattern-period-summary').textContent = timePeriods.timedCount > 0
    ? `基于 ${timePeriods.timedCount} 笔含时间的消费记录`
    : '填写入账“时间”字段即可生成作息画像';
  if (!timePeriods.timedCount) {
    const empty = document.createElement('p');
    empty.className = 'chart-empty';
    empty.textContent = '近 90 天记录未包含具体时间，填写具体时间后可分析早起/夜间消费作息';
    periodRoot.append(empty);
  } else {
    const list = document.createElement('div');
    list.className = 'period-bars';
    for (const bucket of timePeriods.buckets) {
      const row = document.createElement('div');
      row.className = 'period-row';

      const head = document.createElement('div');
      head.className = 'period-row-head';
      const title = document.createElement('span');
      title.className = 'period-label';
      title.textContent = `${bucket.label} · ${bucket.rangeLabel}`;
      const meta = document.createElement('strong');
      meta.className = 'period-meta';
      meta.textContent = `${bucket.count} 笔 (${bucket.share}%) · ${money(bucket.amount)}`;
      head.append(title, meta);

      const track = document.createElement('div');
      track.className = 'period-track';
      const fill = document.createElement('div');
      fill.className = `period-fill period-${bucket.key}`;
      fill.style.width = `${Math.max(bucket.count > 0 ? 4 : 0, bucket.share)}%`;
      track.append(fill);

      row.append(head, track);
      list.append(row);
    }
    periodRoot.append(list);
  }

  // 3. Locations & recurring items
  const habitsRoot = query('#pattern-habits-list');
  habitsRoot.replaceChildren();
  if (!topLocations.length && !recurringItems.length) {
    const empty = document.createElement('p');
    empty.className = 'chart-empty';
    empty.textContent = '暂无足够重复场景，继续记账并填写地点/项目即可发现规律';
    habitsRoot.append(empty);
  } else {
    if (topLocations.length) {
      const locTitle = document.createElement('div');
      locTitle.className = 'habit-subhead';
      locTitle.textContent = '常去地点';
      const chipWrap = document.createElement('div');
      chipWrap.className = 'habit-chip-list';
      for (const item of topLocations) {
        const chip = document.createElement('span');
        chip.className = 'habit-chip';
        chip.textContent = `${item.location} · ${item.count}次 (${money(item.amount)})`;
        chipWrap.append(chip);
      }
      habitsRoot.append(locTitle, chipWrap);
    }
    if (recurringItems.length) {
      const recTitle = document.createElement('div');
      recTitle.className = 'habit-subhead';
      recTitle.textContent = '周期性重复消费（跨天出现 ≥ 2 次）';
      const recList = document.createElement('ul');
      recList.className = 'recurring-list';
      for (const item of recurringItems) {
        const li = document.createElement('li');
        li.className = 'recurring-item';
        const left = document.createElement('div');
        left.className = 'recurring-main';
        const name = document.createElement('strong');
        name.textContent = item.name;
        const sub = document.createElement('span');
        sub.textContent = `${item.category} · ${item.count} 次（跨 ${item.distinctDays} 天${item.avgIntervalDays ? ` · 约每 ${item.avgIntervalDays} 天一次` : ''}）`;
        left.append(name, sub);

        const right = document.createElement('div');
        right.className = 'recurring-amount';
        const avg = document.createElement('strong');
        avg.textContent = `均 ${money(item.avgAmount)}`;
        const total = document.createElement('span');
        total.textContent = `共 ${money(item.totalAmount)}`;
        right.append(avg, total);

        li.append(left, right);
        recList.append(li);
      }
      habitsRoot.append(recTitle, recList);
    }
  }

  // 4. Narrative habit insights
  const insightsRoot = query('#pattern-insights-list');
  insightsRoot.replaceChildren();
  for (const item of insights) {
    const card = document.createElement('article');
    card.className = 'habit-insight-item';
    card.dataset.tone = item.tone || 'neutral';

    const tag = document.createElement('span');
    tag.className = 'habit-insight-tag';
    tag.textContent = item.tag;

    const body = document.createElement('div');
    body.className = 'habit-insight-body';
    const title = document.createElement('strong');
    title.textContent = item.title;
    const desc = document.createElement('p');
    desc.textContent = item.detail;
    body.append(title, desc);

    card.append(tag, body);
    insightsRoot.append(card);
  }
}

function renderDailyAnalysis(days) {
  const root = query('#daily-analysis-chart');
  hideChartTooltip();
  root.replaceChildren();
  if (!days.some((item) => item.expenses > 0)) {
    const empty = document.createElement('p');
    empty.className = 'chart-empty';
    empty.textContent = '这个月还没有支出记录';
    root.append(empty);
    return;
  }

  const svg = svgElement('svg', { class: 'daily-analysis-svg', viewBox: '0 0 720 212', role: 'img', 'aria-label': '本月逐日支出柱状图' });
  const maximum = Math.max(1, ...days.map((item) => item.expenses));
  const left = 48;
  const right = 708;
  const top = 16;
  const bottom = 172;
  const step = (right - left) / days.length;
  const barWidth = Math.min(15, step * 0.62);

  for (let index = 0; index < 4; index += 1) {
    const y = top + (bottom - top) * index / 3;
    svg.append(svgElement('line', { x1: left, y1: y, x2: right, y2: y, class: 'trend-grid-line' }));
    const label = svgElement('text', { x: left - 8, y: y + 4, 'text-anchor': 'end', class: 'trend-axis-label' });
    label.textContent = shortMoney(maximum * (1 - index / 3));
    svg.append(label);
  }

  days.forEach((item, index) => {
    const center = left + step * (index + 0.5);
    const height = item.expenses ? Math.max(3, item.expenses / maximum * (bottom - top)) : 0;
    const text = `${item.date}\n支出：${money(item.expenses)} · ${item.count} 笔`;
    let bar = null;
    if (height > 0) {
      bar = svgElement('rect', {
        x: center - barWidth / 2,
        y: bottom - height,
        width: barWidth,
        height,
        rx: 2.5,
        class: 'daily-analysis-bar',
      });
      const title = svgElement('title');
      title.textContent = text;
      bar.append(title);
      svg.append(bar);
    }
    const hit = svgElement('rect', {
      x: left + step * index,
      y: top,
      width: step,
      height: bottom - top,
      class: 'trend-hover-col',
    });
    hit.addEventListener('mouseenter', (event) => {
      if (bar) bar.style.opacity = '1';
      showChartTooltip(event, text);
    });
    hit.addEventListener('mousemove', (event) => showChartTooltip(event, text));
    hit.addEventListener('mouseleave', () => {
      if (bar) bar.style.opacity = '';
      hideChartTooltip();
    });
    svg.append(hit);
    if (index % 5 === 0 || index === days.length - 1) {
      const label = svgElement('text', { x: center, y: 196, 'text-anchor': 'middle', class: 'trend-axis-label' });
      label.textContent = String(item.day);
      svg.append(label);
    }
  });

  root.append(svg);
}

function renderMonthComparison(current, previous, previousMonth) {
  const root = query('#month-comparison');
  root.replaceChildren();
  const months = [
    { key: 'expenses', label: '支出' },
    { key: 'income', label: '收入' },
  ];
  const maximum = Math.max(1, ...months.flatMap(({ key }) => [current[key], previous[key]]));
  const previousLabel = `${Number(previousMonth.slice(5))} 月`;

  for (const { key, label } of months) {
    const row = document.createElement('section');
    row.className = 'comparison-item';
    const heading = document.createElement('div');
    heading.className = 'comparison-item-heading';
    const title = document.createElement('strong');
    title.textContent = label;
    heading.append(title);
    row.append(heading);

    for (const [period, amount, className] of [
      ['本月', current[key], 'current-period'],
      [previousLabel, previous[key], 'previous-period'],
    ]) {
      const line = document.createElement('div');
      line.className = 'comparison-line';
      const periodLabel = document.createElement('span');
      periodLabel.className = 'comparison-period-label';
      periodLabel.textContent = period;
      const track = document.createElement('span');
      track.className = 'comparison-track';
      const bar = document.createElement('span');
      bar.className = `comparison-bar ${className}`;
      bar.style.width = `${Math.max(0, amount / maximum * 100)}%`;
      track.append(bar);
      const value = document.createElement('strong');
      value.className = 'comparison-value';
      value.textContent = money(amount);
      line.append(periodLabel, track, value);
      row.append(line);
    }
    root.append(row);
  }
}

function renderAnalyticsCategories(items, total) {
  const root = query('#analysis-category-list');
  root.replaceChildren();
  if (!items.length) {
    const empty = document.createElement('p');
    empty.className = 'chart-empty';
    empty.textContent = '这个月还没有支出分类';
    root.append(empty);
    return;
  }

  for (const item of items) {
    const row = document.createElement('div');
    row.className = 'analysis-category-row';
    const heading = document.createElement('div');
    heading.className = 'analysis-category-heading';
    const label = document.createElement('span');
    label.textContent = item.category;
    const value = document.createElement('strong');
    value.textContent = money(item.amount);
    heading.append(label, value);
    const track = document.createElement('span');
    track.className = 'category-bar-track';
    const bar = document.createElement('span');
    bar.className = 'category-bar';
    const share = total ? item.amount / total * 100 : 0;
    bar.style.width = `${Math.min(100, share)}%`;
    track.append(bar);
    const detail = document.createElement('span');
    detail.className = 'analysis-category-foot';
    detail.textContent = `${share.toFixed(1)}% · ${item.count} 笔`;
    row.append(heading, track, detail);
    root.append(row);
  }
}

function renderLargestExpense(item) {
  const root = query('#largest-expense');
  root.replaceChildren();
  if (!item) {
    const empty = document.createElement('p');
    empty.className = 'chart-empty';
    empty.textContent = '这个月还没有支出记录';
    root.append(empty);
    return;
  }

  const category = document.createElement('span');
  category.className = 'largest-expense-category';
  category.append(icon(categoryIcons[item.category] || 'receipt'));
  const name = document.createElement('strong');
  name.textContent = item.category;
  category.append(name);
  const amount = document.createElement('strong');
  amount.className = 'largest-expense-amount';
  amount.textContent = `−${money(item.amount)}`;
  const note = document.createElement('p');
  note.className = 'largest-expense-note';
  note.textContent = item.project || '未填写项目';
  const date = document.createElement('span');
  date.className = 'largest-expense-date';
  date.textContent = item.occurredOn;
  root.append(category, amount, note, date);
}

function formatDate(value) {
  const [year, month, day] = value.split('-').map(Number);
  return dayFormat.format(new Date(year, month - 1, day));
}

function transactionRow(item, recent = false) {
  const row = document.createElement('article');
  row.className = `transaction-row${recent ? ' recent-row' : ''}`;
  row.dataset.kind = item.kind;
  const symbol = document.createElement('span');
  symbol.className = 'transaction-icon';
  symbol.append(icon(categoryIcons[item.category] || 'receipt'));
  const main = document.createElement('span');
  main.className = 'transaction-main';
  const category = document.createElement('span');
  category.className = 'transaction-title';
  category.textContent = item.category;
  const kind = document.createElement('span');
  kind.className = 'transaction-detail';
  kind.textContent = item.project || (item.kind === 'expense' ? '支出' : '收入');
  main.append(category, kind);
  const description = document.createElement('span');
  description.className = 'transaction-sub';
  if (item.content) {
    const content = document.createElement('span');
    content.className = 'transaction-note';
    content.textContent = item.content;
    description.append(content);
  }
  const date = document.createElement('span');
  date.className = 'transaction-date';
  date.textContent = formatDate(item.occurredOn);
  description.append(date);
  const amount = document.createElement('span');
  amount.className = `transaction-amount ${item.kind === 'income' ? 'amount-income' : 'amount-expense'}`;
  amount.textContent = `${item.kind === 'income' ? '+' : '−'}${money(item.amount)}`;
  row.append(symbol, main, description, amount);
  return row;
}

function actionButton(action, item) {
  const button = document.createElement('button');
  button.className = 'icon-button row-action';
  button.type = 'button';
  button.dataset.action = action;
  button.dataset.id = item.id;
  button.title = action === 'edit' ? '编辑记录' : '删除记录';
  button.setAttribute('aria-label', `${action === 'edit' ? '编辑' : '删除'} ${item.category} 记录`);
  button.append(icon(action === 'edit' ? 'edit' : 'trash'));
  return button;
}

function renderRecent(items) {
  const root = query('#recent-list');
  root.replaceChildren();
  if (!items.length) {
    const empty = document.createElement('p');
    empty.className = 'chart-empty';
    empty.textContent = '当月还没有记录';
    root.append(empty);
  } else {
    items.slice(0, 5).forEach((item) => root.append(transactionRow(item, true)));
  }
}

function sortedRecords(records) {
  const factor = state.sortDir === 'asc' ? 1 : -1;
  return [...records].sort((a, b) => {
    if (state.sortKey === 'amount') {
      return (a.amount - b.amount) * factor || (b.id - a.id);
    }
    if (state.sortKey === 'category') {
      return a.category.localeCompare(b.category, 'zh-CN') * factor || b.occurredOn.localeCompare(a.occurredOn);
    }
    const dateDiff = a.occurredOn.localeCompare(b.occurredOn) * factor;
    if (dateDiff !== 0) return dateDiff;
    const timeA = a.detailTime || '';
    const timeB = b.detailTime || '';
    if (Boolean(timeA) !== Boolean(timeB)) return timeA ? 1 : -1;
    if (timeA !== timeB) return timeA.localeCompare(timeB) * factor;
    return (a.id - b.id) * factor;
  });
}

function updateSortIndicators() {
  all('.sort-btn').forEach((button) => {
    const active = button.dataset.sort === state.sortKey;
    button.classList.toggle('is-active', active);
    const th = button.closest('th');
    if (th) {
      th.setAttribute('aria-sort', active ? (state.sortDir === 'asc' ? 'ascending' : 'descending') : 'none');
    }
    const useEl = query('use', button);
    if (useEl) {
      useEl.setAttribute('href', active ? (state.sortDir === 'asc' ? '#i-arrow-up' : '#i-arrow-down') : '#i-sort');
    }
  });
}

function renderRecordsTable() {
  const ordered = sortedRecords(state.records);
  const total = ordered.length;
  const pageSize = Math.max(1, Number(state.recordsPageSize || 10));
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  state.recordsPage = Math.min(Math.max(1, Number(state.recordsPage || 1)), totalPages);
  const startIndex = (state.recordsPage - 1) * pageSize;
  const pageRows = ordered.slice(startIndex, startIndex + pageSize);

  query('#record-count').textContent = total
    ? `第 ${startIndex + 1}–${startIndex + pageRows.length} 条，共 ${total} 条记录`
    : '共 0 条记录';
  query('#nav-count').textContent = `${total}`;
  const pagination = query('#records-pagination');
  if (pagination) {
    pagination.hidden = total === 0;
    query('#records-page-info').textContent = `${state.recordsPage} / ${totalPages}`;
    query('#records-prev-page').disabled = state.recordsPage <= 1;
    query('#records-next-page').disabled = state.recordsPage >= totalPages;
  }
  updateSortIndicators();
  const body = query('#records-body');
  body.replaceChildren();
  for (const item of pageRows) {
    const row = document.createElement('tr');
    row.dataset.kind = item.kind;
    const categoryCell = document.createElement('td');
    const label = document.createElement('span');
    label.className = 'record-category';
    const dot = document.createElement('span');
    dot.className = 'record-category-dot';
    const name = document.createElement('span');
    name.textContent = item.category;
    label.append(dot, name);
    categoryCell.append(label);
    const projectCell = document.createElement('td');
    const description = document.createElement('span');
    description.className = 'record-content';
    description.textContent = item.project || item.note || '—';
    projectCell.append(description);
    if (item.content) {
      const contentText = document.createElement('small');
      contentText.textContent = item.content;
      projectCell.append(document.createElement('br'), contentText);
    }
    if (state.ledgerScope === 'household' && item.createdBy) {
      const attribution = document.createElement('small');
      attribution.textContent = `${item.content ? ' · ' : ''}记录人：${item.createdBy}`;
      if (!item.content) projectCell.append(document.createElement('br'));
      projectCell.append(attribution);
    }
    projectCell.title = [item.project, item.content].filter(Boolean).join(' · ');
    const date = document.createElement('td');
    const dateLabel = document.createElement('span');
    dateLabel.className = 'record-date';
    dateLabel.textContent = item.occurredOn;
    date.append(dateLabel);
    const placeAndTime = [item.detailTime, item.location].filter(Boolean).join(' · ');
    if (placeAndTime) {
      const details = document.createElement('small');
      details.textContent = placeAndTime;
      date.append(document.createElement('br'), details);
    }
    const amountCell = document.createElement('td');
    const amount = document.createElement('span');
    amount.className = `record-amount ${item.kind === 'income' ? 'amount-income' : 'amount-expense'}`;
    amount.textContent = `${item.kind === 'income' ? '+' : '−'}${money(item.amount)}`;
    amountCell.append(amount);
    const actionCell = document.createElement('td');
    const actions = document.createElement('span');
    actions.className = 'table-actions';
    if (state.ledgerScope === 'member') {
      const readOnly = document.createElement('small');
      readOnly.className = 'readonly-label';
      readOnly.textContent = '只读';
      actions.append(readOnly);
    } else {
      actions.append(actionButton('edit', item), actionButton('delete', item));
    }
    actionCell.append(actions);
    row.append(categoryCell, projectCell, date, amountCell, actionCell);
    body.append(row);
  }
  query('.records-table').hidden = !ordered.length;
  query('#records-empty').hidden = Boolean(ordered.length);
}

async function loadRecords() {
  const requestId = ++state.recordRequest;
  setTopbarLoading(true);
  const params = new URLSearchParams({ month: state.month });
  params.set('scope', state.ledgerScope);
  if (state.ledgerScope === 'member' && state.memberView) params.set('memberId', state.memberView.id);
  if (state.filter !== 'all') params.set('kind', state.filter);
  if (state.search) params.set('q', state.search);
  try {
    const result = await api(`/api/transactions?${params}`);
    if (requestId !== state.recordRequest) return result;
    state.records = result.transactions;
    renderRecordsTable();
    return result;
  } finally {
    setTopbarLoading(false);
  }
}

function syncEntryCategoryChips(selectedValue) {
  all('.quick-chip', query('#entry-category-chips')).forEach((chip) => {
    chip.classList.toggle('is-active', chip.dataset.categoryChip === selectedValue);
  });
}

function fillEntryCategories(kind, selected = '', form = query('#entry-form')) {
  const select = query('[name="category"]', form);
  select.replaceChildren();
  const categories = [...(state.categories[kind] ?? options[kind])];
  if (selected && !categories.includes(selected)) categories.push(selected);
  categories.forEach((value) => {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = value;
    select.append(option);
  });
  const activeValue = selected && categories.includes(selected) ? selected : categories[0];
  select.value = activeValue;

  const chipsRoot = query('#entry-category-chips');
  chipsRoot.replaceChildren();
  categories.slice(0, 6).forEach((value) => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = `quick-chip${value === activeValue ? ' is-active' : ''}`;
    chip.dataset.categoryChip = value;
    chip.textContent = value;
    chipsRoot.append(chip);
  });
}

function setEntryKind(kind, selected = '', form = query('#entry-form')) {
  state.kind = kind;
  all('.entry-type', form).forEach((button) => {
    const active = button.dataset.kind === kind;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-selected', String(active));
    button.tabIndex = active ? 0 : -1;
  });
  fillEntryCategories(kind, selected, form);
}

function openEntry(item = null) {
  state.editing = item?.id ?? null;
  const form = query('#entry-form');
  form.reset();
  clearFormErrors(form, 'data-entry-error');
  setEntryKind(item?.kind ?? 'expense', item?.category ?? '', form);
  query('#entry-title').textContent = item ? '编辑记录' : '记一笔';
  query('span', query('#entry-submit')).textContent = item ? '保存修改' : '保存记录';
  query('[name="amount"]', form).value = item ? (item.amount / 100).toFixed(2) : '';
  const initialCategory = item?.category ?? state.categories[state.kind][0];
  query('[name="category"]', form).value = initialCategory;
  syncEntryCategoryChips(initialCategory);
  const occurredInput = query('[name="occurredOn"]', form);
  const maxDate = today();
  occurredInput.max = maxDate;
  occurredInput.value = item?.occurredOn ?? maxDate;
  query('[name="detailTime"]', form).value = item?.detailTime ?? '';
  query('[name="location"]', form).value = item?.location ?? (!item && state.profileType === 'student' ? '学校' : '');
  query('[name="content"]', form).value = item?.content ?? '';
  query('[name="project"]', form).value = item?.project ?? item?.note ?? '';
  errorMessage(query('#entry-error'));
  openModalDialog(query('#entry-dialog'), '[name="amount"]');
}

function validateEntryForm(form) {
  clearFormErrors(form, 'data-entry-error');
  let valid = true;
  const amount = Number(query('[name="amount"]', form).value);
  if (!Number.isFinite(amount) || amount < 0.01 || amount > 100000000) {
    setFieldError(form, '[data-entry-error="amount"]', 'amount', '请输入 0.01 到 1 亿元之间的有效金额');
    valid = false;
  }
  const occurredOn = query('[name="occurredOn"]', form).value;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(occurredOn)) {
    setFieldError(form, '[data-entry-error="occurredOn"]', 'occurredOn', '请选择有效日期');
    valid = false;
  } else if (occurredOn > today()) {
    setFieldError(form, '[data-entry-error="occurredOn"]', 'occurredOn', '日期不能晚于今天');
    valid = false;
  }
  return valid;
}

async function saveEntry(event) {
  event.preventDefault();
  const form = event.currentTarget;
  if (!validateEntryForm(form)) return;
  const submit = query('#entry-submit');
  setButtonLoading(submit, true);
  errorMessage(query('#entry-error'));
  const payload = Object.fromEntries(new FormData(form));
  payload.kind = state.kind;
  payload.amount = String(payload.amount).trim();
  const editing = state.editing;
  try {
    await api(scoped(editing ? `/api/transactions/${editing}` : '/api/transactions'), {
      method: editing ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    query('#entry-dialog').close();
    toast(editing ? '记录已更新。' : '记录已保存。');
    await refreshOverview();
  } catch (error) {
    errorMessage(query('#entry-error'), error.message);
  } finally {
    setButtonLoading(submit, false);
  }
}

let commentUnreadTimer = null;
let commentPanelObserver = null;

function syncUnreadCommentIndicators(count) {
  const unread = Math.max(0, Number(count || 0));
  state.unreadCommentsCount = unread;
  const overviewDot = query('#overview-unread-dot');
  const personalDot = query('#personal-unread-dot');
  const panelBadge = query('#comments-unread-badge');
  const markReadBtn = query('#ledger-comments-mark-read');
  if (overviewDot) overviewDot.hidden = unread === 0;
  if (personalDot) personalDot.hidden = unread === 0;
  if (panelBadge) {
    panelBadge.hidden = unread === 0;
    if (unread > 0) panelBadge.textContent = `${unread} 条新点评`;
  }
  if (markReadBtn) {
    markReadBtn.hidden = unread === 0 || state.ledgerScope !== 'personal';
  }
}

async function refreshUnreadComments({ announce = false } = {}) {
  if (!state.user || state.isGuest) {
    syncUnreadCommentIndicators(0);
    return;
  }
  try {
    const result = await api('/api/ledger-comments/unread');
    state.lastSeenCommentId = Number(result.lastSeenCommentId || 0);
    const count = Number(result.count || 0);
    syncUnreadCommentIndicators(count);
    const latest = result.latest;
    if (announce && latest && latest.id > state.lastNotifiedCommentId) {
      state.lastNotifiedCommentId = latest.id;
      const preview = String(latest.content || '').slice(0, 26);
      const suffix = String(latest.content || '').length > 26 ? '…' : '';
      const noun = latest.parentId ? '回复' : '点评';
      toast(`收到 ${latest.authorName || '家庭成员'} 的新${noun}：「${preview}${suffix}」`);
    }
  } catch { /* ignore transient network issues */ }
}

async function markCommentsRead(lastCommentId = 0) {
  if (!state.user || state.isGuest || state.unreadCommentsCount === 0) return;
  try {
    const result = await api('/api/ledger-comments/read', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lastCommentId }),
    });
    state.lastSeenCommentId = Number(result.lastSeenCommentId || state.lastSeenCommentId);
    syncUnreadCommentIndicators(0);
    all('#ledger-comments-list .ledger-comment-item.is-unread').forEach((item) => {
      item.classList.remove('is-unread');
      item.querySelector('.comment-new-pill')?.remove();
    });
  } catch { /* ignore */ }
}

function startCommentUnreadPolling() {
  stopCommentUnreadPolling();
  if (!state.user || state.isGuest) return;
  commentUnreadTimer = window.setInterval(() => {
    if (document.visibilityState === 'visible') {
      refreshUnreadComments({ announce: true });
    }
  }, 60_000);
}

function stopCommentUnreadPolling() {
  if (commentUnreadTimer) {
    window.clearInterval(commentUnreadTimer);
    commentUnreadTimer = null;
  }
}

async function refreshLedgerComments() {
  const panel = query('#ledger-comments-panel');
  const list = query('#ledger-comments-list');
  const form = query('#ledger-comment-form');
  if (!panel || !list || !form) return;
  const visible = state.ledgerScope === 'member' || (state.ledgerScope === 'personal' && !state.isGuest && Boolean(state.household));
  panel.hidden = !visible;
  if (!visible) return;
  query('#ledger-comments-caption').textContent = state.ledgerScope === 'member' && state.memberView
    ? `为「${state.memberView.name}」的账本写下点评或建议`
    : '家庭成员查看你的个人账本后，可在这里看到点评并回复';
  try {
    const params = new URLSearchParams({ month: state.month });
    const url = scoped(`/api/ledger-comments?${params}`);
    const result = await api(url);
    const seenId = Number(result.lastSeenCommentId ?? state.lastSeenCommentId ?? 0);
    state.lastSeenCommentId = seenId;
    list.replaceChildren();
    if (!result.comments.length) {
      const empty = document.createElement('li');
      empty.className = 'access-request-empty';
      empty.textContent = '暂无点评，欢迎留下第一条建议。';
      list.append(empty);
      return;
    }
    const allRows = result.comments || [];
    const rootComments = allRows.filter((c) => !c.parentId);
    const repliesByParent = new Map();
    for (const c of allRows) {
      if (!c.parentId) continue;
      if (!repliesByParent.has(c.parentId)) repliesByParent.set(c.parentId, []);
      repliesByParent.get(c.parentId).push(c);
    }
    for (const replies of repliesByParent.values()) {
      replies.sort((a, b) => Number(a.id) - Number(b.id));
    }

    let unreadHere = 0;
    const isCommentUnread = (comment) => (
      Number(comment.authorId) !== Number(state.user?.id)
      && Number(comment.id) > seenId
      && (Number(comment.targetUserId) === Number(state.user?.id) || Number(comment.replyToUserId) === Number(state.user?.id))
    );

    const makeReplyForm = (parentId, replyToUserId, replyToName, mountEl) => {
      query('.ledger-inline-reply-form', list)?.remove();
      const replyForm = document.createElement('form');
      replyForm.className = 'ledger-inline-reply-form';
      replyForm.noValidate = true;
      const input = document.createElement('input');
      input.type = 'text';
      input.maxLength = 300;
      input.placeholder = `回复 ${replyToName || '成员'}…`;
      input.setAttribute('aria-label', `回复 ${replyToName || '成员'}`);
      const sendBtn = document.createElement('button');
      sendBtn.type = 'submit';
      sendBtn.className = 'button button-primary';
      sendBtn.style.minHeight = '32px';
      sendBtn.style.padding = '0 12px';
      sendBtn.style.fontSize = '12px';
      sendBtn.textContent = '发送';
      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'text-button';
      cancelBtn.style.fontSize = '12px';
      cancelBtn.textContent = '取消';
      cancelBtn.addEventListener('click', () => replyForm.remove());
      replyForm.append(input, sendBtn, cancelBtn);
      replyForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        const text = input.value.trim();
        if (!text) return toast('请输入回复内容。', 'error');
        setButtonLoading(sendBtn, true);
        try {
          const payload = {
            scope: state.ledgerScope === 'member' ? 'member' : 'personal',
            month: state.month,
            parentId,
            replyToUserId,
            content: text,
          };
          if (state.ledgerScope === 'member' && state.memberView) payload.memberId = state.memberView.id;
          await api('/api/ledger-comments', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
          await refreshLedgerComments();
          toast('回复已发送。');
        } catch (error) {
          toast(error.message, 'error');
        } finally {
          setButtonLoading(sendBtn, false);
        }
      });
      mountEl.append(replyForm);
      input.focus();
    };

    rootComments.forEach((comment) => {
      const isUnread = isCommentUnread(comment);
      if (isUnread) unreadHere += 1;
      const row = document.createElement('li');
      row.className = `ledger-comment-item${isUnread ? ' is-unread' : ''}`;

      const topRow = document.createElement('div');
      topRow.className = 'ledger-comment-row';
      const body = document.createElement('div');
      body.className = 'ledger-comment-body';
      const meta = document.createElement('div');
      meta.className = 'ledger-comment-meta';
      const author = document.createElement('strong');
      author.textContent = comment.authorName || '成员';
      meta.append(author);
      if (isUnread) {
        const pill = document.createElement('span');
        pill.className = 'comment-new-pill';
        pill.textContent = '新';
        meta.append(pill);
      }
      const stamp = document.createElement('span');
      stamp.textContent = `${comment.month !== 'all' ? `${comment.month} · ` : ''}${String(comment.createdAt || '').replace('T', ' ').slice(0, 16)}`;
      meta.append(stamp);
      const text = document.createElement('p');
      text.className = 'ledger-comment-text';
      text.textContent = comment.content;
      body.append(meta, text);

      const actions = document.createElement('div');
      actions.className = 'ledger-comment-actions';
      const replyBtn = document.createElement('button');
      replyBtn.type = 'button';
      replyBtn.className = 'ledger-comment-reply-btn';
      replyBtn.textContent = '回复';
      replyBtn.addEventListener('click', () => makeReplyForm(comment.id, comment.authorId, comment.authorName, row));
      actions.append(replyBtn);

      if (Number(comment.authorId) === Number(state.user?.id) || Number(comment.targetUserId) === Number(state.user?.id)) {
        const del = document.createElement('button');
        del.className = 'icon-button ledger-comment-delete';
        del.type = 'button';
        del.dataset.commentId = comment.id;
        del.title = '删除点评';
        del.setAttribute('aria-label', '删除点评');
        del.append(icon('trash'));
        actions.append(del);
      }
      topRow.append(body, actions);
      row.append(topRow);

      const replies = repliesByParent.get(comment.id) || [];
      if (replies.length) {
        const replyList = document.createElement('ul');
        replyList.className = 'ledger-reply-list';
        replies.forEach((reply) => {
          const replyUnread = isCommentUnread(reply);
          if (replyUnread) unreadHere += 1;
          const item = document.createElement('li');
          item.className = `ledger-reply-item${replyUnread ? ' is-unread' : ''}`;
          const content = document.createElement('div');
          content.className = 'ledger-reply-content';
          if (replyUnread) {
            const pill = document.createElement('span');
            pill.className = 'comment-new-pill';
            pill.style.marginRight = '5px';
            pill.textContent = '新';
            content.append(pill);
          }
          const aName = document.createElement('span');
          aName.className = 'ledger-reply-author';
          aName.textContent = reply.authorName || '成员';
          content.append(aName);
          if (reply.replyToName) {
            const verb = document.createElement('span');
            verb.className = 'ledger-reply-verb';
            verb.textContent = '回复';
            const tName = document.createElement('span');
            tName.className = 'ledger-reply-author';
            tName.textContent = reply.replyToName;
            content.append(verb, tName);
          }
          const colon = document.createTextNode(`：${reply.content}`);
          content.append(colon);
          const rTime = document.createElement('span');
          rTime.className = 'ledger-reply-time';
          rTime.textContent = String(reply.createdAt || '').replace('T', ' ').slice(5, 16);
          content.append(rTime);

          const rActions = document.createElement('div');
          rActions.className = 'ledger-comment-actions';
          const rReplyBtn = document.createElement('button');
          rReplyBtn.type = 'button';
          rReplyBtn.className = 'ledger-comment-reply-btn';
          rReplyBtn.textContent = '回复';
          rReplyBtn.addEventListener('click', () => makeReplyForm(comment.id, reply.authorId, reply.authorName, row));
          rActions.append(rReplyBtn);
          if (Number(reply.authorId) === Number(state.user?.id) || Number(reply.targetUserId) === Number(state.user?.id)) {
            const rDel = document.createElement('button');
            rDel.className = 'icon-button ledger-comment-delete';
            rDel.type = 'button';
            rDel.dataset.commentId = reply.id;
            rDel.title = '删除回复';
            rDel.setAttribute('aria-label', '删除回复');
            rDel.append(icon('trash'));
            rActions.append(rDel);
          }
          item.append(content, rActions);
          replyList.append(item);
        });
        row.append(replyList);
      }

      list.append(row);
    });
    if (unreadHere > state.unreadCommentsCount) {
      syncUnreadCommentIndicators(unreadHere);
    }
    if (!commentPanelObserver && 'IntersectionObserver' in window) {
      commentPanelObserver = new IntersectionObserver((entries) => {
        if (entries.some((entry) => entry.isIntersecting) && state.ledgerScope === 'personal' && state.unreadCommentsCount > 0) {
          markCommentsRead();
        }
      }, { threshold: 0.4 });
      commentPanelObserver.observe(panel);
    }
  } catch {
    list.replaceChildren();
  }
}

async function exportCsv() {
  const button = query('#export-button');
  setButtonLoading(button, true);
  try {
    const range = query('#export-range')?.value || 'all';
    const params = new URLSearchParams({ range, month: state.month });
    const response = await fetch(scoped(`/api/export.csv?${params}`), { credentials: 'same-origin' });
    if (!response.ok) {
      const result = await response.json();
      throw new Error(result.error || '导出失败。');
    }
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement('a');
    link.href = url;
    link.download = `分寸账本-${range}-${today()}.csv`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('CSV 文件已导出。');
  } catch (error) {
    toast(error.message, 'error');
  } finally {
    setButtonLoading(button, false);
  }
}

async function importFile(file) {
  const isXlsx = /\.xlsx$/i.test(file.name);
  const pickBtn = query('#import-dialog-pick');
  const mainBtn = query('#import-button');
  setButtonLoading(pickBtn, true);
  setButtonLoading(mainBtn, true);
  try {
    const maxBytes = isXlsx ? 4 * 1024 * 1024 : 2 * 1024 * 1024;
    if (file.size > maxBytes) {
      throw new Error(isXlsx ? 'Excel 文件不能超过 4 MB。' : 'CSV 文件不能超过 2 MB。');
    }
    const result = await api(scoped(isXlsx ? '/api/import.xlsx' : '/api/import.csv'), {
      method: 'POST',
      headers: {
        'Content-Type': isXlsx
          ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
          : 'text/csv; charset=utf-8',
      },
      body: isXlsx ? await file.arrayBuffer() : await file.text(),
    });
    const importDialog = query('#import-dialog');
    if (importDialog?.open) importDialog.close();
    state.sortKey = 'occurredOn';
    state.sortDir = 'desc';
    toast(`成功导入 ${result.imported} 条记录。`);
    await refreshOverview();
  } catch (error) {
    toast(error.message, 'error');
  } finally {
    setButtonLoading(pickBtn, false);
    setButtonLoading(mainBtn, false);
    query('#import-file').value = '';
  }
}

function downloadTemplate() {
  const content = `\uFEFFdate,time,type,category,amount,location,project,content\r\n${today()},12:30:00,expense,餐饮,26.50,学校,"午饭，外卖",土豆牛肉盖浇饭\r\n${today()},18:00:00,income,兼职,500.00,,兼职结算,设计稿\r\n`;
  const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = '分寸记账导入模板.csv';
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function refreshRecords() {
  try {
    await loadRecords();
  } catch (error) {
    if (error.message === '请先登录。') showAuth();
    else if (state.ledgerScope === 'member' && /无权|不在|过期|不存在/.test(error.message)) {
      state.memberView = null;
      state.ledgerScope = 'personal';
      syncLedgerUi();
      toast('成员账本访问权限已失效，已切回个人账本。', 'error');
      await refreshOverview();
    } else toast(error.message, 'error');
  }
}

async function switchView(view) {
  const views = {
    overview: { element: query('#overview-view'), label: '总览' },
    analysis: { element: query('#analysis-view'), label: '数据分析' },
    transactions: { element: query('#transactions-view'), label: '收支明细' },
    household: { element: query('#household-view'), label: '家庭组' },
  };
  if (!views[view]) return;
  if (view === 'household' && state.isGuest) return toast('游客模式请注册登录后使用家庭组。', 'error');
  hideChartTooltip();
  Object.entries(views).forEach(([key, item]) => { item.element.hidden = key !== view; });
  query('#breadcrumb-current').textContent = views[view].label;
  all('[data-view]').forEach((button) => {
    if (button.classList.contains('nav-link') || button.classList.contains('mobile-tab')) {
      button.classList.toggle('is-active', button.dataset.view === view);
    }
  });
  if (view === 'transactions') await refreshRecords();
  if (view === 'analysis' && !state.dashboard) await refreshOverview();
  if (view === 'household') {
    try {
      await refreshHousehold();
    } catch (error) {
      toast(error.message, 'error');
    }
  }
}

function setMonth(value) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) return;
  state.month = value;
  query('#overview-month').value = value;
  query('#analysis-month').value = value;
  query('#records-month').value = value;
  refreshOverview();
}

function stepMonth(delta) {
  const [year, month] = state.month.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1 + delta, 1));
  const next = `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
  setMonth(next);
}

async function switchLedgerScope(scope) {
  if (scope === 'household' && (!state.household || state.isGuest)) return toast('请先登录并创建或加入家庭组。', 'error');
  if (scope === 'member' && (!state.memberView || !state.memberView.access?.canView)) return toast('请先获得成员同意后再查看个人账本。', 'error');
  if (!['personal', 'household', 'member'].includes(scope) || state.ledgerScope === scope) return;
  if (scope !== 'member') state.memberView = null;
  state.ledgerScope = scope;
  syncLedgerUi();
  try {
    state.categories = await api(scoped('/api/categories'));
  } catch (error) {
    toast(error.message, 'error');
  }
  await refreshOverview();
}

async function refreshHousehold() {
  if (state.isGuest) return;
  const result = await api('/api/household');
  state.household = result.household;
  const household = state.household;
  query('#household-empty').hidden = Boolean(household);
  query('#household-detail').hidden = !household;
  query('#household-ledger-tab').hidden = !household;
  if (!household) {
    if (state.ledgerScope === 'household') await switchLedgerScope('personal');
    query('#household-access-panel').hidden = true;
    return;
  }
  if (state.ledgerScope === 'member' && (!state.memberView || !household.members.some((member) => member.id === state.memberView.id && member.access?.canView))) {
    await switchLedgerScope('personal');
  }
  query('#household-name').textContent = household.name;
  query('#household-member-count').textContent = `${household.members.length} 位成员`;
  query('#household-invite-row').hidden = household.role !== 'owner';
  query('#household-invite-code').textContent = household.inviteCode || '';
  query('#household-leave').hidden = household.role !== 'member';
  query('#household-refresh-invite').hidden = household.role !== 'owner';
  const members = query('#household-members');
  members.replaceChildren();
  for (const member of household.members) {
    const item = document.createElement('li');
    const avatar = document.createElement('span');
    avatar.className = 'avatar';
    avatar.textContent = [...member.name][0] || '成';
    const details = document.createElement('span');
    details.className = 'household-member-info';
    const name = document.createElement('strong');
    name.textContent = member.name;
    const profile = document.createElement('small');
    profile.textContent = profileLabels[member.profileType] ?? profileLabels.student;
    details.append(name, profile);
    const role = document.createElement('span');
    role.className = `member-role${member.role === 'owner' ? ' is-owner' : ''}`;
    role.textContent = member.role === 'owner' ? '创建者' : '成员';
    item.append(avatar, details, role);
    const actions = document.createElement('span');
    actions.className = 'member-actions';
    if (member.id !== state.user.id) {
      if (member.access?.canView) {
        const view = document.createElement('button');
        view.className = 'button button-outline member-view';
        view.type = 'button';
        view.dataset.userId = member.id;
        view.textContent = '查看账本';
        actions.append(view);
      } else if (member.access?.outgoing?.status === 'pending') {
        const cancel = document.createElement('button');
        cancel.className = 'button button-outline member-cancel-request';
        cancel.type = 'button';
        cancel.dataset.userId = member.id;
        cancel.dataset.requestId = member.access.outgoing.id;
        cancel.textContent = '取消申请';
        actions.append(cancel);
      } else {
        const request = document.createElement('button');
        request.className = 'button button-outline member-request';
        request.type = 'button';
        request.dataset.userId = member.id;
        request.textContent = member.access?.outgoing?.status === 'rejected' ? '再次申请' : '请求访问';
        actions.append(request);
      }
    }
    if (household.role === 'owner' && member.role === 'member') {
      const remove = document.createElement('button');
      remove.className = 'icon-button member-remove';
      remove.type = 'button';
      remove.dataset.userId = member.id;
      remove.title = `移除 ${member.name}`;
      remove.setAttribute('aria-label', `移除家庭成员 ${member.name}`);
      remove.append(icon('trash'));
      actions.append(remove);
    }
    if (actions.childElementCount) item.append(actions);
    members.append(item);
  }
  const accessPanel = query('#household-access-panel');
  const incomingRoot = query('#household-access-incoming');
  const approvedRoot = query('#household-access-approved');
  accessPanel.hidden = household.members.length < 2;
  incomingRoot.replaceChildren();
  approvedRoot.replaceChildren();
  const incomingRequests = household.accessRequests?.incoming ?? [];
  const pendingRequests = incomingRequests.filter((request) => request.status === 'pending');
  const approvedRequests = incomingRequests.filter((request) => request.status === 'approved');
  if (!pendingRequests.length && !approvedRequests.length) {
    const empty = document.createElement('p');
    empty.className = 'access-request-empty';
    empty.textContent = '暂无待处理或已生效的访问申请。点击成员右侧的“请求访问”可发起申请。';
    incomingRoot.append(empty);
  } else {
    pendingRequests.forEach((request) => {
      const row = document.createElement('div');
      row.className = 'access-request-row';
      const text = document.createElement('span');
      text.textContent = `${request.requesterName} 申请查看你的个人账本`;
      const buttons = document.createElement('span');
      buttons.className = 'access-request-actions';
      for (const action of ['approve', 'reject']) {
        const button = document.createElement('button');
        button.className = `button ${action === 'approve' ? 'button-primary' : 'button-outline'} access-response`;
        button.type = 'button';
        button.dataset.requestId = request.id;
        button.dataset.action = action;
        button.textContent = action === 'approve' ? '同意' : '拒绝';
        buttons.append(button);
      }
      row.append(text, buttons);
      incomingRoot.append(row);
    });
    approvedRequests.forEach((request) => {
      const row = document.createElement('div');
      row.className = 'access-request-row';
      const text = document.createElement('span');
      text.textContent = `${request.requesterName} 目前可只读查看你的个人账本`;
      const revoke = document.createElement('button');
      revoke.className = 'button button-outline button-danger-outline access-revoke';
      revoke.type = 'button';
      revoke.dataset.requestId = request.id;
      revoke.dataset.requesterName = request.requesterName;
      revoke.textContent = '撤销授权';
      row.append(text, revoke);
      approvedRoot.append(row);
    });
  }
  renderHouseholdAuditLogs(household.auditLogs ?? []);
}

const auditActionLabels = {
  'household.create': '创建了家庭组',
  'household.join': '加入了家庭组',
  'household.leave': '退出了家庭组',
  'household.invite_rotate': '更换了家庭邀请码',
  'household.member_remove': '移除了家庭成员',
  'household.tx_create': '新增了家庭账本记录',
  'household.tx_update': '编辑了家庭账本记录',
  'household.tx_delete': '删除了家庭账本记录',
  'household.tx_import': '导入了家庭账本 CSV',
  'access.request': '发起了个人账本访问申请',
  'access.approve': '同意了个人账本访问申请',
  'access.reject': '拒绝了个人账本访问申请',
  'access.cancel': '取消了个人账本访问申请',
  'access.revoke': '撤销了个人账本查看权限',
  'member.ledger_view': '查看了成员只读账本',
  'member.ledger_export': '导出了成员只读账本 CSV',
  'ledger.comment': '对个人账本发表了点评',
};

function renderHouseholdAuditLogs(logs) {
  const root = query('#household-audit-list');
  if (!root) return;
  root.replaceChildren();
  if (!logs.length) {
    const empty = document.createElement('li');
    empty.className = 'access-request-empty';
    empty.textContent = '暂无协作与访问日志。';
    root.append(empty);
    return;
  }
  logs.forEach((item) => {
    const row = document.createElement('li');
    row.className = 'audit-log-row';
    const text = document.createElement('span');
    text.className = 'audit-log-text';
    const label = auditActionLabels[item.action] ?? item.action;
    text.textContent = `${item.actorName} ${label}${item.detail ? `（${item.detail}）` : ''}`;
    const time = document.createElement('span');
    time.className = 'audit-log-time';
    time.textContent = String(item.createdAt || '').replace('T', ' ').slice(0, 16);
    row.append(text, time);
    root.append(row);
  });
}

async function submitHouseholdForm(event, endpoint) {
  event.preventDefault();
  const form = event.currentTarget;
  if (!form.reportValidity()) return;
  const submit = query('button[type="submit"]', form);
  submit.disabled = true;
  try {
    const body = Object.fromEntries(new FormData(form));
    if (body.inviteCode) body.inviteCode = body.inviteCode.toUpperCase();
    await api(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    form.reset();
    await refreshHousehold();
    toast(endpoint.endsWith('/join') ? '已加入家庭组。' : '家庭组已创建。');
  } catch (error) {
    toast(error.message, 'error');
  } finally {
    submit.disabled = false;
  }
}

async function handleLogout() {
  try {
    await api('/api/auth/logout', { method: 'POST' });
    showAuth();
    toast('已退出登录。');
  } catch (error) {
    toast(error.message, 'error');
  }
}

function renderThemeStudio(cfg = getThemeConfig()) {
  all('[data-appearance]').forEach((button) => {
    button.classList.toggle('is-active', button.dataset.appearance === cfg.appearance);
  });

  const presetGrid = query('#theme-preset-grid');
  presetGrid.replaceChildren();
  for (const preset of THEME_PRESETS) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = `preset-card${cfg.preset === preset.id ? ' is-active' : ''}`;
    card.dataset.presetId = preset.id;

    const thumb = document.createElement('div');
    thumb.className = 'preset-thumb';
    thumb.dataset.p = preset.id;
    const nav = document.createElement('span');
    nav.className = 'preset-thumb-nav';
    const main = document.createElement('span');
    main.className = 'preset-thumb-main';
    const bar = document.createElement('span');
    bar.className = 'preset-thumb-bar';
    const cards = document.createElement('span');
    cards.className = 'preset-thumb-cards';
    cards.append(document.createElement('span'), document.createElement('span'));
    main.append(bar, cards);
    thumb.append(nav, main);

    const top = document.createElement('div');
    top.className = 'preset-card-top';
    const title = document.createElement('strong');
    title.textContent = preset.name;
    top.append(title);

    const desc = document.createElement('p');
    desc.textContent = preset.desc;
    card.append(thumb, top, desc);
    presetGrid.append(card);
  }

  const swatchList = query('#mono-swatch-list');
  swatchList.replaceChildren();
  for (const swatch of MONO_COLORS) {
    const button = document.createElement('button');
    button.type = 'button';
    const active = cfg.preset === 'mono' && cfg.monoColor.toLowerCase() === swatch.hex.toLowerCase();
    button.className = `mono-swatch${active ? ' is-active' : ''}`;
    button.dataset.monoHex = swatch.hex;
    const dot = document.createElement('span');
    dot.className = 'mono-swatch-dot';
    dot.style.background = swatch.hex;
    const label = document.createElement('span');
    label.textContent = swatch.name;
    button.append(dot, label);
    swatchList.append(button);
  }
  query('#mono-color-picker').value = cfg.monoColor || '#235d4b';

  const fxPills = query('#fx-mode-pills');
  fxPills.replaceChildren();
  for (const fx of FX_MODES) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `fx-pill${cfg.fxMode === fx.id ? ' is-active' : ''}`;
    button.dataset.fxMode = fx.id;
    button.textContent = fx.name;
    fxPills.append(button);
  }

  query('#fx-spotlight-toggle').checked = Boolean(cfg.spotlight);
  query('#fx-glass-toggle').checked = Boolean(cfg.glass);
  query('#fx-number-toggle').checked = Boolean(cfg.numberAnim);

  const wpList = query('#builtin-wallpaper-list');
  wpList.replaceChildren();
  for (const wp of BUILTIN_WALLPAPERS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `wallpaper-pill${cfg.wallpaperType === wp.id ? ' is-active' : ''}`;
    button.dataset.wallpaperId = wp.id;
    button.textContent = wp.name;
    wpList.append(button);
  }

  const hasWallpaper = cfg.wallpaperType && cfg.wallpaperType !== 'none';
  query('#wallpaper-clear-btn').hidden = !hasWallpaper;
  query('#wallpaper-sliders').hidden = !hasWallpaper;
  query('#wallpaper-blur').value = String(cfg.wallpaperBlur ?? 10);
  query('#wallpaper-blur-val').textContent = `${cfg.wallpaperBlur ?? 10}px`;
  query('#wallpaper-opacity').value = String(cfg.wallpaperOpacity ?? 84);
  query('#wallpaper-opacity-val').textContent = `${cfg.wallpaperOpacity ?? 84}%`;
  query('#wallpaper-dim').value = String(cfg.wallpaperDim ?? 28);
  query('#wallpaper-dim-val').textContent = `${cfg.wallpaperDim ?? 28}%`;
}

function bindThemeStudio() {
  const dialog = query('#theme-dialog');
  renderThemeStudio();
  subscribeThemeChange((cfg) => renderThemeStudio(cfg));

  all('[data-open-theme]').forEach((button) => {
    button.addEventListener('click', () => {
      renderThemeStudio();
      openModalDialog(dialog, '#theme-close');
    });
  });

  query('#theme-close').addEventListener('click', () => dialog.close());
  query('#theme-done').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });

  all('[data-appearance]').forEach((button) => {
    button.addEventListener('click', () => updateThemeConfig({ appearance: button.dataset.appearance }));
  });

  query('#theme-preset-grid').addEventListener('click', (event) => {
    const card = event.target.closest('[data-preset-id]');
    if (card) updateThemeConfig({ preset: card.dataset.presetId });
  });

  query('#mono-swatch-list').addEventListener('click', (event) => {
    const swatch = event.target.closest('[data-mono-hex]');
    if (swatch) updateThemeConfig({ preset: 'mono', monoColor: swatch.dataset.monoHex });
  });

  query('#mono-color-picker').addEventListener('input', (event) => {
    updateThemeConfig({ preset: 'mono', monoColor: event.currentTarget.value });
  });

  query('#fx-mode-pills').addEventListener('click', (event) => {
    const pill = event.target.closest('[data-fx-mode]');
    if (pill) updateThemeConfig({ fxMode: pill.dataset.fxMode });
  });

  query('#fx-spotlight-toggle').addEventListener('change', (event) => {
    updateThemeConfig({ spotlight: event.currentTarget.checked });
  });
  query('#fx-glass-toggle').addEventListener('change', (event) => {
    updateThemeConfig({ glass: event.currentTarget.checked });
  });
  query('#fx-number-toggle').addEventListener('change', (event) => {
    updateThemeConfig({ numberAnim: event.currentTarget.checked });
  });

  query('#builtin-wallpaper-list').addEventListener('click', (event) => {
    const pill = event.target.closest('[data-wallpaper-id]');
    if (!pill) return;
    const id = pill.dataset.wallpaperId;
    updateThemeConfig({ wallpaperType: id, ...(id === 'none' ? { wallpaperData: '' } : {}) });
  });

  query('#wallpaper-upload-btn').addEventListener('click', () => query('#wallpaper-file').click());
  query('#wallpaper-file').addEventListener('change', async (event) => {
    const input = event.currentTarget;
    const [file] = input.files;
    if (!file) return;
    try {
      const dataUrl = await processWallpaperFile(file);
      updateThemeConfig({ wallpaperType: 'custom', wallpaperData: dataUrl });
      toast('自定义壁纸已应用。');
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      input.value = '';
    }
  });

  query('#wallpaper-clear-btn').addEventListener('click', () => {
    updateThemeConfig({ wallpaperType: 'none', wallpaperData: '' });
    toast('已清除壁纸。');
  });

  query('#wallpaper-blur').addEventListener('input', (event) => {
    updateThemeConfig({ wallpaperBlur: Number(event.currentTarget.value) });
  });
  query('#wallpaper-opacity').addEventListener('input', (event) => {
    updateThemeConfig({ wallpaperOpacity: Number(event.currentTarget.value) });
  });
  query('#wallpaper-dim').addEventListener('input', (event) => {
    updateThemeConfig({ wallpaperDim: Number(event.currentTarget.value) });
  });

  query('#theme-reset').addEventListener('click', () => {
    resetThemeConfig();
    toast('已恢复默认主题设置。');
  });
}

function validateAuthForm(form) {
  clearFormErrors(form, 'data-field-error');
  const registering = form.dataset.mode === 'register';
  let valid = true;
  if (registering) {
    const name = query('[name="name"]', form).value.trim();
    if (name.length < 2 || name.length > 32) {
      setFieldError(form, '[data-field-error="name"]', 'name', '昵称需为 2 到 32 个字符');
      valid = false;
    }
  }
  const email = query('[name="email"]', form).value.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    setFieldError(form, '[data-field-error="email"]', 'email', '请输入有效的邮箱地址');
    valid = false;
  }
  const password = query('[name="password"]', form).value;
  if (registering ? !/^(?=.*[A-Za-z])(?=.*\d).{8,72}$/.test(password) : (password.length < 8 || password.length > 72)) {
    setFieldError(form, '[data-field-error="password"]', 'password', registering ? '密码需为 8 到 72 位，且同时包含字母和数字' : '请输入 8 到 72 位密码');
    valid = false;
  }
  return valid;
}

function bindEvents() {
  all('[data-theme-toggle]').forEach((button) => button.addEventListener('click', toggleAppearanceQuick));
  bindThemeStudio();

  const pwToggle = query('#password-toggle');
  if (pwToggle) {
    pwToggle.addEventListener('click', () => {
      const input = query('#auth-form [name="password"]');
      const nextVisible = input.type === 'password';
      input.type = nextVisible ? 'text' : 'password';
      pwToggle.dataset.visible = String(nextVisible);
      pwToggle.setAttribute('aria-label', nextVisible ? '隐藏密码' : '显示密码');
      pwToggle.title = nextVisible ? '隐藏密码' : '显示密码';
    });
  }

  const rememberBox = query('#remember-password');
  if (rememberBox) {
    rememberBox.addEventListener('change', () => {
      if (!rememberBox.checked) clearSavedLogin();
    });
  }

  all('[data-auth-mode]').forEach((button) => {
    button.addEventListener('click', () => setAuthMode(button.dataset.authMode === 'register'));
  });
  query('#auth-switch').addEventListener('click', () => setAuthMode(query('#auth-form').dataset.mode !== 'register'));
  query('#auth-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    if (!validateAuthForm(form)) return;
    const submit = query('#auth-submit');
    setButtonLoading(submit, true);
    errorMessage(query('#auth-error'));
    try {
      const endpoint = form.dataset.mode === 'register' ? '/api/auth/register' : '/api/auth/login';
      const rawPayload = Object.fromEntries(new FormData(form));
      const rememberChecked = Boolean(query('#remember-password', form)?.checked);
      delete rawPayload.rememberPassword;
      const result = await api(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(rawPayload),
      });
      if (form.dataset.mode !== 'register') {
        if (rememberChecked) {
          saveLoginCredentials(String(rawPayload.email || '').trim(), String(rawPayload.password || ''));
        } else {
          clearSavedLogin();
        }
      } else if (rememberChecked) {
        saveLoginCredentials(String(rawPayload.email || '').trim(), String(rawPayload.password || ''));
      }
      await enterWorkspace(result.user, undefined, { suppressOnboarding: Boolean(result.recoveryKey) });
      if (result.recoveryKey) {
        showRecoveryKeyDialog(result.recoveryKey, result.user.email);
        query('#recovery-key-dialog').addEventListener('close', () => window.setTimeout(maybeStartOnboarding, 180), { once: true });
      }
    } catch (error) {
      errorMessage(query('#auth-error'), error.message);
    } finally {
      setButtonLoading(submit, false);
    }
  });

  const resetDialog = query('#reset-password-dialog');
  const resetForm = query('#reset-password-form');
  query('#forgot-password-btn').addEventListener('click', () => {
    resetForm.reset();
    const typedEmail = query('#auth-form [name="email"]').value.trim();
    if (typedEmail) resetForm.elements.email.value = typedEmail;
    errorMessage(query('#reset-password-error'));
    openModalDialog(resetDialog, typedEmail ? '[name="recoveryKey"]' : '[name="email"]');
  });
  query('#reset-password-close').addEventListener('click', () => resetDialog.close());
  query('#reset-password-cancel').addEventListener('click', () => resetDialog.close());
  resetDialog.addEventListener('click', (event) => {
    if (event.target === resetDialog) resetDialog.close();
  });
  resetForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const err = query('#reset-password-error');
    errorMessage(err);
    const submit = query('button[type="submit"]', resetForm);
    setButtonLoading(submit, true);
    try {
      const payload = Object.fromEntries(new FormData(resetForm));
      const result = await api('/api/auth/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      resetDialog.close();
      clearSavedLogin();
      query('#auth-form [name="email"]').value = payload.email.trim();
      query('#auth-form [name="password"]').value = '';
      toast('密码已重设，请使用新密码登录。');
      if (result.recoveryKey) showRecoveryKeyDialog(result.recoveryKey, payload.email.trim());
    } catch (error) {
      errorMessage(err, error.message);
    } finally {
      setButtonLoading(submit, false);
    }
  });

  const recoveryDialog = query('#recovery-key-dialog');
  query('#recovery-key-close').addEventListener('click', () => recoveryDialog.close());
  query('#recovery-key-done').addEventListener('click', () => recoveryDialog.close());
  recoveryDialog.addEventListener('click', (event) => {
    if (event.target === recoveryDialog) recoveryDialog.close();
  });
  query('#recovery-key-copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(activeRecoveryKey);
      toast('安全恢复密钥已复制。');
    } catch {
      toast('复制失败，请手动选中或下载备份文件。', 'error');
    }
  });
  query('#recovery-key-download').addEventListener('click', () => {
    const content = `分寸账本安全恢复密钥\r\n账户邮箱：${activeRecoveryEmail}\r\n恢复密钥：${activeRecoveryKey}\r\n\r\n请妥善保管此文件，勿泄漏给他人。忘记密码时可凭此密钥在登录页重设密码。\r\n`;
    const url = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = '分寸账本-恢复密钥.txt';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  query('#demo-login').addEventListener('click', async (event) => {
    const button = event.currentTarget;
    setButtonLoading(button, true);
    try {
      const result = await api('/api/auth/demo', { method: 'POST' });
      await enterWorkspace(result.user);
    } catch (error) {
      errorMessage(query('#auth-error'), error.message);
    } finally {
      setButtonLoading(button, false);
    }
  });

  query('#guest-login').addEventListener('click', async (event) => {
    const button = event.currentTarget;
    setButtonLoading(button, true);
    errorMessage(query('#auth-error'));
    try {
      const result = await api('/api/auth/guest', { method: 'POST' });
      await enterWorkspace(result.user, null);
      toast('已进入游客模式。');
    } catch (error) {
      errorMessage(query('#auth-error'), error.message);
    } finally {
      setButtonLoading(button, false);
    }
  });

  query('#context-banner-action').addEventListener('click', (event) => {
    const action = event.currentTarget.dataset.bannerAction;
    if (action === 'return-personal') switchLedgerScope('personal');
    else if (action === 'export-csv') exportCsv();
    else if (action === 'setup-recovery') {
      openAccountDialog();
      window.setTimeout(() => query('#account-recovery-form [name="password"]')?.focus(), 50);
    }
  });

  query('#ledger-comment-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const input = query('#ledger-comment-input');
    const content = input.value.trim();
    if (!content) return toast('请输入点评内容。', 'error');
    const submit = query('button[type="submit"]', form);
    setButtonLoading(submit, true);
    try {
      const body = { scope: state.ledgerScope === 'member' ? 'member' : 'personal', month: state.month, content };
      if (state.ledgerScope === 'member' && state.memberView) body.memberId = state.memberView.id;
      await api('/api/ledger-comments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      input.value = '';
      if (state.ledgerScope === 'personal') await markCommentsRead();
      await refreshLedgerComments();
      toast('点评已发布。');
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      setButtonLoading(submit, false);
    }
  });

  query('#ledger-comments-mark-read')?.addEventListener('click', () => markCommentsRead());

  query('#ledger-comments-list').addEventListener('click', async (event) => {
    const btn = event.target.closest('.ledger-comment-delete');
    if (!btn) return;
    btn.disabled = true;
    try {
      await api(`/api/ledger-comments/${encodeURIComponent(btn.dataset.commentId)}`, { method: 'DELETE' });
      await refreshLedgerComments();
      toast('点评已删除。');
    } catch (error) {
      toast(error.message, 'error');
      btn.disabled = false;
    }
  });

  query('#logout-button').addEventListener('click', handleLogout);
  query('#mobile-logout-button').addEventListener('click', handleLogout);

  const openAccountDialog = () => {
    if (!state.user || state.isGuest) return toast('游客模式暂不支持修改账户资料，请先注册登录。', 'error');
    const dialog = query('#account-dialog');
    query('#account-dialog-email').textContent = state.user.email;
    const profileForm = query('#account-profile-form');
    profileForm.elements.name.value = state.user.name;
    profileForm.elements.profileType.value = state.profileType;
    errorMessage(query('#account-profile-error'));
    query('#account-password-form').reset();
    errorMessage(query('#account-password-error'));
    query('#account-recovery-form').reset();
    errorMessage(query('#account-recovery-error'));
    query('#account-delete-form').reset();
    errorMessage(query('#account-delete-error'));
    openModalDialog(dialog, '#account-profile-form [name="name"]');
  };
  query('#account-settings-btn').addEventListener('click', openAccountDialog);
  query('#mobile-account-btn').addEventListener('click', openAccountDialog);
  query('#account-dialog-close').addEventListener('click', () => query('#account-dialog').close());
  query('#account-dialog').addEventListener('click', (event) => {
    if (event.target === event.currentTarget) event.currentTarget.close();
  });
  query('#account-export-btn').addEventListener('click', exportCsv);
  query('#account-profile-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const err = query('#account-profile-error');
    errorMessage(err);
    const submit = query('button[type="submit"]', form);
    setButtonLoading(submit, true);
    try {
      const payload = Object.fromEntries(new FormData(form));
      const result = await api('/api/account/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      state.user = result.user;
      state.profileType = result.user.profileType;
      query('#account-name').textContent = result.user.name;
      query('#account-avatar').textContent = [...result.user.name][0] || '账';
      query('#account-profile').textContent = profileLabels[state.profileType] ?? profileLabels.student;
      state.categories = await api(scoped('/api/categories'));
      toast('账户资料已更新。');
    } catch (error) {
      errorMessage(err, error.message);
    } finally {
      setButtonLoading(submit, false);
    }
  });
  query('#account-password-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const err = query('#account-password-error');
    errorMessage(err);
    const submit = query('button[type="submit"]', form);
    setButtonLoading(submit, true);
    try {
      const payload = Object.fromEntries(new FormData(form));
      await api('/api/account/password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      form.reset();
      toast('密码已更新，其余设备会话已自动退出。');
    } catch (error) {
      errorMessage(err, error.message);
    } finally {
      setButtonLoading(submit, false);
    }
  });
  query('#account-recovery-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const err = query('#account-recovery-error');
    errorMessage(err);
    const password = form.elements.password.value;
    if (!password) return errorMessage(err, '请输入当前密码。');
    const submit = query('button[type="submit"]', form);
    setButtonLoading(submit, true);
    try {
      const result = await api('/api/account/recovery-key', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      form.reset();
      if (state.user) state.user.needsRecoveryKey = false;
      syncContextBanner();
      query('#account-dialog').close();
      showRecoveryKeyDialog(result.recoveryKey, state.user?.email || '');
      toast('已生成新的安全恢复密钥。');
    } catch (error) {
      errorMessage(err, error.message);
    } finally {
      setButtonLoading(submit, false);
    }
  });
  query('#account-delete-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const err = query('#account-delete-error');
    errorMessage(err);
    const password = form.elements.password.value;
    if (!password) return errorMessage(err, '请输入当前密码。');
    const ok = await confirmAction('注销账户将永久删除您的个人资料和所有个人流水记录，确定继续吗？', {
      title: '永久注销账户',
      confirmText: '确认注销',
      danger: true,
    });
    if (!ok) return;
    const submit = query('button[type="submit"]', form);
    setButtonLoading(submit, true);
    try {
      await api('/api/account', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      query('#account-dialog').close();
      showAuth();
      toast('账户已注销。');
    } catch (error) {
      errorMessage(err, error.message);
    } finally {
      setButtonLoading(submit, false);
    }
  });

  all('.ledger-tab').forEach((button) => button.addEventListener('click', () => switchLedgerScope(button.dataset.scope)));
  query('#household-create-form').addEventListener('submit', (event) => submitHouseholdForm(event, '/api/household'));
  query('#household-join-form').addEventListener('submit', (event) => submitHouseholdForm(event, '/api/household/join'));
  query('#household-join-form [name="inviteCode"]').addEventListener('input', (event) => {
    event.currentTarget.value = event.currentTarget.value.toUpperCase().replace(/[^A-F0-9]/g, '').slice(0, 10);
  });
  query('#household-copy-invite').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(state.household.inviteCode);
      toast('邀请码已复制。');
    } catch {
      toast('复制失败，请手动选中邀请码。', 'error');
    }
  });
  query('#household-refresh-invite').addEventListener('click', async () => {
    const ok = await confirmAction('更换后，原邀请码将立即失效，未加入的成员需使用新邀请码。', {
      title: '更换家庭邀请码',
      confirmText: '确认更换',
    });
    if (!ok) return;
    try {
      const result = await api('/api/household/invite-code', { method: 'POST' });
      state.household = result.household;
      await refreshHousehold();
      toast('邀请码已更新。');
    } catch (error) {
      toast(error.message, 'error');
    }
  });
  query('#household-members').addEventListener('click', async (event) => {
    const button = event.target.closest('.member-remove, .member-request, .member-cancel-request, .member-view');
    if (!button) return;
    const member = state.household.members.find((item) => String(item.id) === button.dataset.userId);
    if (!member) return;
    if (button.classList.contains('member-cancel-request')) {
      button.disabled = true;
      try {
        const result = await api(`/api/household/access-requests/${encodeURIComponent(button.dataset.requestId)}`, { method: 'DELETE' });
        state.household = result.household;
        await refreshHousehold();
        toast(`已取消对 ${member.name} 的访问申请。`);
      } catch (error) {
        toast(error.message, 'error');
      } finally {
        button.disabled = false;
      }
      return;
    }
    if (button.classList.contains('member-request')) {
      try {
        const result = await api('/api/household/access-requests', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ targetUserId: member.id }),
        });
        state.household = result.household;
        await refreshHousehold();
        toast(`已向 ${member.name} 发送访问申请。`);
      } catch (error) {
        toast(error.message, 'error');
      }
      return;
    }
    if (button.classList.contains('member-view')) {
      state.memberView = member;
      if (state.ledgerScope === 'member') state.ledgerScope = 'personal';
      await switchLedgerScope('member');
      toast(`已切换到 ${member.name} 的只读账本。`);
      return;
    }
    const ok = await confirmAction(`确定将「${member.name}」移出家庭组吗？对方已记录的家庭流水仍会保留。`, {
      title: '移除家庭成员',
      confirmText: '确认移除',
      danger: true,
    });
    if (!ok) return;
    try {
      const result = await api(`/api/household/members/${encodeURIComponent(member.id)}`, { method: 'DELETE' });
      state.household = result.household;
      await refreshHousehold();
      toast(`${member.name} 已移出家庭组。`);
    } catch (error) {
      toast(error.message, 'error');
    }
  });
  query('#household-access-incoming').addEventListener('click', async (event) => {
    const button = event.target.closest('.access-response');
    if (!button) return;
    button.disabled = true;
    try {
      const result = await api(`/api/household/access-requests/${encodeURIComponent(button.dataset.requestId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: button.dataset.action }),
      });
      state.household = result.household;
      await refreshHousehold();
      toast(button.dataset.action === 'approve' ? '已同意访问申请。' : '已拒绝访问申请。');
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      button.disabled = false;
    }
  });
  query('#household-access-approved').addEventListener('click', async (event) => {
    const button = event.target.closest('.access-revoke');
    if (!button) return;
    const ok = await confirmAction(`确定撤销「${button.dataset.requesterName}」查看你个人账本的权限吗？`, {
      title: '撤销只读授权',
      confirmText: '确认撤销',
      danger: true,
    });
    if (!ok) return;
    button.disabled = true;
    try {
      const result = await api(`/api/household/access-requests/${encodeURIComponent(button.dataset.requestId)}`, { method: 'DELETE' });
      state.household = result.household;
      await refreshHousehold();
      toast(`已撤销 ${button.dataset.requesterName} 的查看权限。`);
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      button.disabled = false;
    }
  });
  query('#household-leave').addEventListener('click', async () => {
    const ok = await confirmAction(`确定退出「${state.household.name}」吗？退出后将无法查看家庭共享账本。`, {
      title: '退出家庭组',
      confirmText: '确认退出',
      danger: true,
    });
    if (!ok) return;
    try {
      await api('/api/household/leave', { method: 'DELETE' });
      if (state.ledgerScope !== 'personal') await switchLedgerScope('personal');
      await refreshHousehold();
      toast('已退出家庭组。');
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  query('#quick-add').addEventListener('click', () => openEntry());
  query('[data-empty-add]').addEventListener('click', () => openEntry());
  all('[data-close-dialog]').forEach((button) => button.addEventListener('click', () => query('#entry-dialog').close()));
  all('.entry-type').forEach((button) => button.addEventListener('click', () => setEntryKind(button.dataset.kind)));
  all('[data-trend-mode]').forEach((button) => button.addEventListener('click', () => {
    state.trendMode = button.dataset.trendMode;
    all('[data-trend-mode]').forEach((tab) => {
      const selected = tab === button;
      tab.classList.toggle('is-active', selected);
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
    });
    if (state.dashboard) renderTrend(state.dashboard);
  }));
  setupTablistKeyboard('#ledger-switch', '.ledger-tab');
  setupTablistKeyboard('.trend-controls', '[data-trend-mode]');
  setupTablistKeyboard('.entry-type-tabs', '.entry-type');
  document.addEventListener('pointerdown', (event) => {
    if (event.pointerType !== 'mouse' && !event.target.closest('.trend-chart, .daily-analysis-chart, #chart-tooltip')) {
      hideChartTooltip();
    }
  });
  query('#entry-form').addEventListener('submit', saveEntry);
  query('#entry-category-chips').addEventListener('click', (event) => {
    const chip = event.target.closest('[data-category-chip]');
    if (!chip) return;
    query('#entry-form [name="category"]').value = chip.dataset.categoryChip;
    syncEntryCategoryChips(chip.dataset.categoryChip);
  });
  query('#entry-form [name="category"]').addEventListener('change', (event) => {
    syncEntryCategoryChips(event.currentTarget.value);
  });
  all('[data-date-offset]').forEach((button) => {
    button.addEventListener('click', () => {
      query('#entry-form [name="occurredOn"]').value = offsetDate(Number(button.dataset.dateOffset));
    });
  });
  query('#entry-dialog').addEventListener('click', (event) => {
    if (event.target === event.currentTarget) event.currentTarget.close();
  });

  all('[data-view]').forEach((button) => button.addEventListener('click', () => switchView(button.dataset.view)));
  query('#overview-month').addEventListener('change', (event) => setMonth(event.currentTarget.value));
  query('#analysis-month').addEventListener('change', (event) => setMonth(event.currentTarget.value));
  query('#records-month').addEventListener('change', (event) => setMonth(event.currentTarget.value));
  all('[data-month-step]').forEach((button) => {
    button.addEventListener('click', () => stepMonth(Number(button.dataset.monthStep)));
  });
  all('[data-month-today]').forEach((button) => {
    button.addEventListener('click', () => setMonth(currentMonth()));
  });
  all('.sort-btn').forEach((button) => {
    button.addEventListener('click', () => {
      const key = button.dataset.sort;
      if (state.sortKey === key) {
        state.sortDir = state.sortDir === 'desc' ? 'asc' : 'desc';
      } else {
        state.sortKey = key;
        state.sortDir = key === 'category' ? 'asc' : 'desc';
      }
      renderRecordsTable();
    });
  });
  all('.filter-tab').forEach((button) => button.addEventListener('click', () => {
    state.filter = button.dataset.filter;
    state.recordsPage = 1;
    all('.filter-tab').forEach((tab) => tab.classList.toggle('is-selected', tab === button));
    refreshRecords();
  }));

  query('#records-page-size')?.addEventListener('change', (event) => {
    state.recordsPageSize = Math.max(1, Number(event.currentTarget.value) || 10);
    state.recordsPage = 1;
    renderRecordsTable();
  });
  query('#records-prev-page')?.addEventListener('click', () => {
    if (state.recordsPage > 1) {
      state.recordsPage -= 1;
      renderRecordsTable();
    }
  });
  query('#records-next-page')?.addEventListener('click', () => {
    const totalPages = Math.max(1, Math.ceil(state.records.length / Math.max(1, Number(state.recordsPageSize || 10))));
    if (state.recordsPage < totalPages) {
      state.recordsPage += 1;
      renderRecordsTable();
    }
  });

  let searchTimer;
  query('#record-search').addEventListener('input', (event) => {
    state.search = event.currentTarget.value.trim();
    state.recordsPage = 1;
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(refreshRecords, 180);
  });
  query('#records-body').addEventListener('click', async (event) => {
    const button = event.target.closest('[data-action]');
    if (!button) return;
    const item = state.records.find((record) => String(record.id) === button.dataset.id);
    if (!item) return toast('这条记录已更新，请刷新后重试。', 'error');
    if (button.dataset.action === 'edit') return openEntry(item);
    const ok = await confirmAction(`删除「${item.category} · ${money(item.amount)}」这笔记录后将无法恢复。`, {
      title: '删除记录',
      confirmText: '确认删除',
      danger: true,
    });
    if (!ok) return;
    try {
      await api(scoped(`/api/transactions/${item.id}`), { method: 'DELETE' });
      toast('记录已删除。');
      await refreshOverview();
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  query('#export-button').addEventListener('click', exportCsv);
  const importDialog = query('#import-dialog');
  query('#import-button').addEventListener('click', () => openModalDialog(importDialog, '#import-dialog-pick'));
  query('#import-dialog-close').addEventListener('click', () => importDialog.close());
  importDialog.addEventListener('click', (event) => {
    if (event.target === importDialog) importDialog.close();
  });
  query('#import-dialog-template').addEventListener('click', downloadTemplate);
  query('#import-dialog-pick').addEventListener('click', () => query('#import-file').click());
  query('#import-file').addEventListener('change', (event) => {
    const [file] = event.currentTarget.files;
    if (file) importFile(file);
  });
  query('#template-download').addEventListener('click', downloadTemplate);
  const searchKbd = query('#record-search-kbd');
  if (searchKbd && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent)) {
    searchKbd.textContent = '⌘ F';
  }
  window.addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'n' && !query('#workspace').hidden && state.ledgerScope !== 'member') {
      event.preventDefault();
      openEntry();
      return;
    }
    if (query('#transactions-view').hidden) return;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
      event.preventDefault();
      query('#record-search').focus();
    } else if (event.key === '/' && !event.metaKey && !event.ctrlKey && !event.altKey
      && !(document.activeElement instanceof HTMLInputElement || document.activeElement instanceof HTMLTextAreaElement || document.activeElement instanceof HTMLSelectElement)) {
      event.preventDefault();
      query('#record-search').focus();
    }
  });
}

async function initDesktopBridge() {
  const bridge = window.fencunDesktop;
  const bar = query('#desktop-titlebar');
  if (!bridge || !bar) return;
  if (bridge.platform === 'win32') {
    document.documentElement.dataset.desktop = 'windows';
  }
  bar.hidden = false;
  let currentMode = 'local';
  const authHint = query('#desktop-auth-hint');
  const authHintText = query('#desktop-auth-hint-text');
  const authHintBtn = query('#desktop-auth-switch');

  const triggerModeSwitch = (nextMode) => {
    const loader = query('#boot-loader');
    const loaderText = query('#boot-loader-text');
    if (loader) {
      if (loaderText) {
        loaderText.textContent = nextMode === 'cloud'
          ? '正在智能匹配可用云端节点…'
          : '正在切换至本地离线账本…';
      }
      loader.hidden = false;
    }
    bridge.switchMode(nextMode);
  };

  try {
    const info = await bridge.getInfo();
    currentMode = info.mode === 'cloud' ? 'cloud' : 'local';
    const isFallbackCloud = currentMode === 'cloud' && window.location.hostname.endsWith('.onrender.com');
    const badge = query('#desktop-mode-badge');
    if (badge) {
      badge.textContent = currentMode === 'cloud'
        ? (isFallbackCloud ? '云端同步 · 直连备用节点' : '云端同步 · myfinancial3942.site')
        : '本地离线';
    }
    all('[data-desktop-mode]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.desktopMode === currentMode);
    });
    if (authHint && authHintText && authHintBtn) {
      authHint.hidden = false;
      if (currentMode === 'cloud') {
        authHintText.textContent = isFallbackCloud
          ? '已通过国内直连备用节点连接云端账本（fencun-ledger.onrender.com），与网页版账号互通'
          : '已连接云端账本（myfinancial3942.site），可使用网页版账号登录';
        authHintBtn.textContent = '切回本地离线';
      } else {
        authHintText.textContent = '当前为本地离线账本（仅存本机，与网页版账号独立）';
        authHintBtn.textContent = '登录云端账号';
      }
      authHintBtn.addEventListener('click', () => {
        triggerModeSwitch(currentMode === 'cloud' ? 'local' : 'cloud');
      });
    }
  } catch { /* ignore */ }
  all('[data-desktop-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.dataset.desktopMode !== currentMode) {
        triggerModeSwitch(btn.dataset.desktopMode);
      }
    });
  });
  query('#desktop-data-dir')?.addEventListener('click', () => bridge.openDataDir());
}

const ONBOARDING_STEPS = [
  { selector: '#quick-add', title: '快速记一笔', desc: '随时点击右上角“记一笔”，支持区分项目场景、具体时间、地点和内容明细。' },
  { selector: '#ledger-switch', title: '切换个人 / 家庭账本', desc: '个人私密流水与家庭共享账本完全隔离；加入家庭组并获授权后还能只读查看成员账本并写点评。' },
  { selector: '.chart-panel', title: '多维度收支走势', desc: '可在“按月 / 按周 / 按日”间自由切换对比收入、支出与净结余；支持桌面悬停与触屏点按查看明细。' },
  { selector: '[data-view="transactions"]', title: '明细筛选与表格导入导出', desc: '支持按时间范围（近 7 天/本周/本月/全年）导出 CSV，也可直接导入 `.csv` 与 `.xlsx` 账单。' },
  { selector: '[data-open-theme]', title: '主题工坊与安全设置', desc: '可切换浅色/深色模式、动漫/科技/单色主题与本地壁纸，注册用户可在账户设置管理安全恢复密钥。' },
];

let onboardingStepIndex = 0;

function positionOnboardingStep() {
  const overlay = query('#onboarding-overlay');
  if (!overlay || overlay.hidden) return;
  const step = ONBOARDING_STEPS[onboardingStepIndex];
  const target = query(step.selector);
  const spotlight = query('#onboarding-spotlight');
  const card = query('#onboarding-card');

  query('#onboarding-step-badge').textContent = `${onboardingStepIndex + 1} / ${ONBOARDING_STEPS.length}`;
  query('#onboarding-title').textContent = step.title;
  query('#onboarding-desc').textContent = step.desc;
  query('#onboarding-next').textContent = onboardingStepIndex >= ONBOARDING_STEPS.length - 1 ? '开始记账' : '下一步';

  const pad = 6;
  if (target && !target.closest('[hidden]') && target.getBoundingClientRect().width > 0) {
    const rect = target.getBoundingClientRect();
    spotlight.hidden = false;
    spotlight.style.top = `${Math.max(4, rect.top - pad)}px`;
    spotlight.style.left = `${Math.max(4, rect.left - pad)}px`;
    spotlight.style.width = `${rect.width + pad * 2}px`;
    spotlight.style.height = `${rect.height + pad * 2}px`;

    const cardWidth = Math.min(window.innerWidth - 32, 340);
    const spaceBelow = window.innerHeight - rect.bottom;
    const cardTop = spaceBelow > 210 ? rect.bottom + 16 : Math.max(16, rect.top - 196);
    const cardLeft = Math.min(window.innerWidth - cardWidth - 16, Math.max(16, rect.left));
    card.style.top = `${cardTop}px`;
    card.style.left = `${cardLeft}px`;
  } else {
    spotlight.hidden = true;
    card.style.top = `${Math.max(24, (window.innerHeight - 200) / 2)}px`;
    card.style.left = `${Math.max(16, (window.innerWidth - Math.min(window.innerWidth - 32, 340)) / 2)}px`;
  }
}

function finishOnboarding() {
  const overlay = query('#onboarding-overlay');
  if (!overlay || overlay.hidden) return;
  overlay.hidden = true;
  if (state.user) state.user.onboardingDone = true;
  try {
    window.localStorage.setItem('fencun-onboarding-done', '1');
  } catch { /* ignore */ }
  if (!state.isGuest) {
    api('/api/account/onboarding', { method: 'POST' }).catch(() => {});
  }
}

function maybeStartOnboarding() {
  if (!state.user || state.user.onboardingDone) return;
  if (state.isGuest) {
    try {
      if (window.localStorage.getItem('fencun-onboarding-done') === '1') return;
    } catch { /* ignore */ }
  }
  const recoveryDialog = query('#recovery-key-dialog');
  if (recoveryDialog?.open) {
    recoveryDialog.addEventListener('close', () => window.setTimeout(maybeStartOnboarding, 180), { once: true });
    return;
  }
  const overlay = query('#onboarding-overlay');
  if (!overlay || !overlay.hidden) return;
  onboardingStepIndex = 0;
  overlay.hidden = false;
  positionOnboardingStep();
}

function bindOnboardingEvents() {
  const overlay = query('#onboarding-overlay');
  if (!overlay) return;
  overlay.addEventListener('click', (event) => {
    if (!event.target.closest('#onboarding-card')) finishOnboarding();
  });
  query('#onboarding-skip').addEventListener('click', finishOnboarding);
  query('#onboarding-next').addEventListener('click', () => {
    if (onboardingStepIndex >= ONBOARDING_STEPS.length - 1) return finishOnboarding();
    onboardingStepIndex += 1;
    positionOnboardingStep();
  });
  window.addEventListener('resize', () => {
    if (!overlay.hidden) positionOnboardingStep();
  });
}

async function start() {
  bindEvents();
  bindOnboardingEvents();
  initDesktopBridge();
  const coldStartTimer = window.setTimeout(() => {
    const label = query('#boot-loader-text');
    if (label && !query('#boot-loader')?.hidden) {
      label.textContent = '服务正在唤醒，请稍候…';
    }
  }, 3000);
  try {
    const config = await api('/api/config');
    state.demo = Boolean(config.demoMode);
    try {
      const session = await api('/api/session');
      await enterWorkspace(session.user, session.household);
    } catch {
      showAuth();
    }
  } catch {
    showAuth();
    errorMessage(query('#auth-error'), '暂时无法连接记账服务，请确认服务器正在运行。');
  } finally {
    window.clearTimeout(coldStartTimer);
    hideBootLoader();
  }
}

start();
