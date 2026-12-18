const STORAGE_KEY = 'fencun_theme_studio_v1';
const LEGACY_THEME_KEY = 'fencun_theme';
const darkMedia = window.matchMedia('(prefers-color-scheme: dark)');
const reduceMotionMedia = window.matchMedia('(prefers-reduced-motion: reduce)');

export const THEME_PRESETS = [
  { id: 'minimal', name: '素雅简约', desc: '高对比纸感留白，专注数据本身' },
  { id: 'mono', name: '纯粹单色', desc: '可任选或自定义一种主色调贯穿全局' },
  { id: 'anime', name: '樱落星海', desc: '二次元晴空樱花与暮色星海绘卷' },
  { id: 'tech', name: '量子科技', desc: '精密网格、霓虹青光与终端质感' },
];

export const MONO_COLORS = [
  { id: 'pine', name: '松石绿', hex: '#235d4b', darkHex: '#389677' },
  { id: 'cobalt', name: '海盐蓝', hex: '#2563eb', darkHex: '#60a5fa' },
  { id: 'violet', name: '丁香紫', hex: '#6d28d9', darkHex: '#a78bfa' },
  { id: 'coral', name: '绯红珊瑚', hex: '#c2410c', darkHex: '#fb923c' },
  { id: 'amber', name: '琥珀金', hex: '#b45309', darkHex: '#f59e0b' },
  { id: 'ink', name: '玄墨单色', hex: '#18181b', darkHex: '#e4e4e7' },
];

export const BUILTIN_WALLPAPERS = [
  { id: 'none', name: '无壁纸' },
  { id: 'aurora', name: '极光流彩' },
  { id: 'mountains', name: '青黛远山' },
  { id: 'cybergrid', name: '赛博光栅' },
];

export const FX_MODES = [
  { id: 'auto', name: '随主题自动' },
  { id: 'sakura', name: '樱花飘落' },
  { id: 'constellation', name: '科技粒子网' },
  { id: 'stardust', name: '微光星尘' },
  { id: 'off', name: '关闭粒子' },
];

const DEFAULT_CONFIG = {
  appearance: 'system', // 'system' | 'light' | 'dark'
  preset: 'minimal', // 'minimal' | 'mono' | 'anime' | 'tech'
  monoColor: '#235d4b',
  fxMode: 'auto', // 'auto' | 'sakura' | 'constellation' | 'stardust' | 'off'
  spotlight: true,
  glass: true,
  numberAnim: true,
  wallpaperType: 'none', // 'none' | 'aurora' | 'mountains' | 'cybergrid' | 'custom'
  wallpaperData: '',
  wallpaperBlur: 10,
  wallpaperOpacity: 84,
  wallpaperDim: 28,
};

let config = { ...DEFAULT_CONFIG };
let onChangeListeners = [];
let animationFrameId = null;
let canvasResizeObserver = null;
let pointerPos = { x: -9999, y: -9999, active: false };

function hexToRgb(hex) {
  const clean = (hex || '').replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return { r: 35, g: 93, b: 75 };
  return {
    r: parseInt(clean.slice(0, 2), 16),
    g: parseInt(clean.slice(2, 4), 16),
    b: parseInt(clean.slice(4, 6), 16),
  };
}

function rgbToHex({ r, g, b }) {
  const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));
  return `#${[clamp(r), clamp(g), clamp(b)].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

function mixRgb(a, b, ratio) {
  return {
    r: a.r + (b.r - a.r) * ratio,
    g: a.g + (b.g - a.g) * ratio,
    b: a.b + (b.b - a.b) * ratio,
  };
}

function relativeLuminance({ r, g, b }) {
  const toLinear = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function loadConfig() {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return { ...DEFAULT_CONFIG, ...parsed };
    }
    const legacy = window.localStorage.getItem(LEGACY_THEME_KEY);
    if (legacy === 'light' || legacy === 'dark') {
      return { ...DEFAULT_CONFIG, appearance: legacy };
    }
  } catch {
    // Ignore storage read errors
  }
  return { ...DEFAULT_CONFIG };
}

function saveConfig() {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
  } catch {
    // If wallpaper data exceeds quota, drop wallpaperData gracefully and retry
    try {
      const fallback = { ...config, wallpaperType: 'none', wallpaperData: '' };
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(fallback));
    } catch {
      // Ignore
    }
  }
}

export function getThemeConfig() {
  return { ...config };
}

export function getResolvedAppearance() {
  if (config.appearance === 'light' || config.appearance === 'dark') return config.appearance;
  return darkMedia.matches ? 'dark' : 'light';
}

export function getEffectiveFxMode() {
  if (reduceMotionMedia.matches) return 'off';
  if (config.fxMode && config.fxMode !== 'auto') return config.fxMode;
  if (config.preset === 'anime') return 'sakura';
  if (config.preset === 'tech') return 'constellation';
  if (config.preset === 'mono') return 'stardust';
  return 'off';
}

function makeSvgDataUrl(svgString) {
  return `url("data:image/svg+xml,${encodeURIComponent(svgString.replace(/\s+/g, ' ').trim())}")`;
}

function buildBuiltinWallpaperUrl(id, isDark) {
  if (id === 'aurora') {
    const bg = isDark ? '#0b101b' : '#eef4fb';
    const c1 = isDark ? '#0ea5e9' : '#38bdf8';
    const c2 = isDark ? '#8b5cf6' : '#a78bfa';
    const c3 = isDark ? '#10b981' : '#34d399';
    return makeSvgDataUrl(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 800" preserveAspectRatio="xMidYMid slice">
        <defs>
          <radialGradient id="g1" cx="20%" cy="20%" r="60%"><stop offset="0%" stop-color="${c1}" stop-opacity=".48"/><stop offset="100%" stop-color="${c1}" stop-opacity="0"/></radialGradient>
          <radialGradient id="g2" cx="80%" cy="30%" r="58%"><stop offset="0%" stop-color="${c2}" stop-opacity=".44"/><stop offset="100%" stop-color="${c2}" stop-opacity="0"/></radialGradient>
          <radialGradient id="g3" cx="55%" cy="85%" r="65%"><stop offset="0%" stop-color="${c3}" stop-opacity=".38"/><stop offset="100%" stop-color="${c3}" stop-opacity="0"/></radialGradient>
        </defs>
        <rect width="1200" height="800" fill="${bg}"/>
        <rect width="1200" height="800" fill="url(#g1)"/>
        <rect width="1200" height="800" fill="url(#g2)"/>
        <rect width="1200" height="800" fill="url(#g3)"/>
      </svg>
    `);
  }
  if (id === 'mountains') {
    const skyTop = isDark ? '#0f172a' : '#dce8ef';
    const skyBot = isDark ? '#1e293b' : '#f4efe6';
    const m1 = isDark ? '#1e3a4c' : '#9bb7c2';
    const m2 = isDark ? '#152b38' : '#6c8e99';
    const m3 = isDark ? '#0d1b24' : '#40606b';
    const sun = isDark ? '#fde68a' : '#f59e0b';
    return makeSvgDataUrl(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 800" preserveAspectRatio="xMidYMid slice">
        <defs>
          <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${skyTop}"/><stop offset="100%" stop-color="${skyBot}"/></linearGradient>
        </defs>
        <rect width="1200" height="800" fill="url(#sky)"/>
        <circle cx="900" cy="200" r="64" fill="${sun}" opacity="${isDark ? '0.28' : '0.45'}"/>
        <path d="M0 500 Q220 380 460 470 T920 430 T1200 480 L1200 800 L0 800 Z" fill="${m1}" opacity="0.65"/>
        <path d="M0 560 Q300 440 600 540 T1200 500 L1200 800 L0 800 Z" fill="${m2}" opacity="0.78"/>
        <path d="M0 640 Q260 560 540 630 T1020 590 T1200 635 L1200 800 L0 800 Z" fill="${m3}"/>
      </svg>
    `);
  }
  if (id === 'cybergrid') {
    const bg = isDark ? '#050811' : '#eef5fa';
    const line = isDark ? '#06b6d4' : '#0284c7';
    const glow = isDark ? '#3b82f6' : '#38bdf8';
    return makeSvgDataUrl(`
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 800" preserveAspectRatio="xMidYMid slice">
        <defs>
          <pattern id="grid" width="48" height="48" patternUnits="userSpaceOnUse">
            <path d="M 48 0 L 0 0 0 48" fill="none" stroke="${line}" stroke-width="1" stroke-opacity="${isDark ? '0.18' : '0.12'}"/>
          </pattern>
          <radialGradient id="cg" cx="50%" cy="35%" r="55%"><stop offset="0%" stop-color="${glow}" stop-opacity="${isDark ? '0.26' : '0.18'}"/><stop offset="100%" stop-color="${glow}" stop-opacity="0"/></radialGradient>
        </defs>
        <rect width="1200" height="800" fill="${bg}"/>
        <rect width="1200" height="800" fill="url(#grid)"/>
        <rect width="1200" height="800" fill="url(#cg)"/>
      </svg>
    `);
  }
  return 'none';
}

function applyMonoTokens(isDark) {
  const root = document.documentElement;
  const presetMatch = MONO_COLORS.find((item) => item.hex.toLowerCase() === String(config.monoColor).toLowerCase());
  const baseHex = presetMatch && isDark ? presetMatch.darkHex : config.monoColor;
  const rgb = hexToRgb(baseHex);
  const lum = relativeLuminance(rgb);
  const darkTarget = { r: 12, g: 15, b: 14 };
  const lightTarget = { r: 255, g: 255, b: 255 };

  let brandHex = rgbToHex(rgb);
  let brandHoverHex = rgbToHex(mixRgb(rgb, isDark ? lightTarget : darkTarget, 0.16));
  let brandInkHex = brandHex;
  let brandContrastText = lum > 0.52 ? '#111412' : '#ffffff';

  if (isDark && lum < 0.18) {
    brandHex = rgbToHex(mixRgb(rgb, lightTarget, 0.72));
    brandHoverHex = rgbToHex(mixRgb(rgb, lightTarget, 0.85));
    brandInkHex = brandHex;
    brandContrastText = '#111412';
  } else if (!isDark && lum > 0.72) {
    brandHex = rgbToHex(mixRgb(rgb, darkTarget, 0.72));
    brandHoverHex = rgbToHex(mixRgb(rgb, darkTarget, 0.85));
    brandInkHex = brandHex;
    brandContrastText = '#ffffff';
  }

  root.style.setProperty('--mono-brand', brandHex);
  root.style.setProperty('--mono-brand-hover', brandHoverHex);
  root.style.setProperty('--mono-brand-ink', brandInkHex);
  root.style.setProperty('--mono-brand-contrast', brandContrastText);
  root.style.setProperty('--mono-brand-soft', `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${isDark ? 0.2 : 0.12})`);
  root.style.setProperty('--mono-focus-ring', `0 0 0 3px rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${isDark ? 0.34 : 0.22})`);
}

function applyWallpaperTokens(isDark) {
  const root = document.documentElement;
  let wallpaperUrl = 'none';
  if (config.wallpaperType === 'custom' && config.wallpaperData) {
    wallpaperUrl = `url("${config.wallpaperData}")`;
  } else if (config.wallpaperType && config.wallpaperType !== 'none') {
    wallpaperUrl = buildBuiltinWallpaperUrl(config.wallpaperType, isDark);
  }
  const hasWallpaper = wallpaperUrl !== 'none';
  root.dataset.hasWallpaper = hasWallpaper ? 'true' : 'false';
  root.style.setProperty('--wallpaper-image', wallpaperUrl);
  root.style.setProperty('--wallpaper-blur', `${Number(config.wallpaperBlur ?? 10)}px`);
  root.style.setProperty('--wallpaper-dim', String(Math.max(0, Math.min(0.8, Number(config.wallpaperDim ?? 28) / 100))));

  const opacityRatio = Math.max(0.55, Math.min(0.98, Number(config.wallpaperOpacity ?? 84) / 100));
  if (hasWallpaper) {
    if (isDark) {
      root.style.setProperty('--surface-alpha', opacityRatio.toFixed(2));
      root.style.setProperty('--surface-bg-dynamic', `rgb(20 24 22 / ${opacityRatio.toFixed(2)})`);
      root.style.setProperty('--subtle-bg-dynamic', `rgb(28 34 31 / ${Math.min(0.95, opacityRatio + 0.04).toFixed(2)})`);
    } else {
      root.style.setProperty('--surface-alpha', opacityRatio.toFixed(2));
      root.style.setProperty('--surface-bg-dynamic', `rgb(255 255 255 / ${opacityRatio.toFixed(2)})`);
      root.style.setProperty('--subtle-bg-dynamic', `rgb(246 247 244 / ${Math.min(0.96, opacityRatio + 0.05).toFixed(2)})`);
    }
  } else {
    root.style.removeProperty('--surface-alpha');
    root.style.removeProperty('--surface-bg-dynamic');
    root.style.removeProperty('--subtle-bg-dynamic');
  }
}

export function applyThemeConfig() {
  const root = document.documentElement;
  const resolved = getResolvedAppearance();
  const isDark = resolved === 'dark';

  if (config.appearance === 'light' || config.appearance === 'dark') {
    root.dataset.theme = config.appearance;
  } else {
    delete root.dataset.theme;
  }
  root.dataset.resolvedTheme = resolved;
  root.dataset.preset = config.preset;
  root.dataset.glass = config.glass ? 'true' : 'false';
  root.dataset.spotlight = config.spotlight ? 'true' : 'false';

  if (config.preset === 'mono') {
    applyMonoTokens(isDark);
  } else {
    for (const prop of ['--mono-brand', '--mono-brand-hover', '--mono-brand-ink', '--mono-brand-contrast', '--mono-brand-soft', '--mono-focus-ring']) {
      root.style.removeProperty(prop);
    }
  }

  applyWallpaperTokens(isDark);

  const metaColors = {
    minimal: isDark ? '#0f1210' : '#f4f4f1',
    mono: isDark ? '#0f1114' : '#f4f5f7',
    anime: isDark ? '#120f24' : '#fdf4f7',
    tech: isDark ? '#060b14' : '#eef4f9',
  };
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.setAttribute('content', metaColors[config.preset] || metaColors.minimal);

  window.fencunDesktop?.setTitleBarTheme?.({
    isDark,
    color: metaColors[config.preset] || metaColors.minimal,
    symbolColor: isDark ? '#e6edf3' : '#1f2328',
  });

  const nextLabel = isDark ? '浅色模式' : '深色模式';
  document.querySelectorAll('[data-theme-toggle]').forEach((button) => {
    button.setAttribute('aria-label', `切换到${nextLabel}`);
    button.title = `切换到${nextLabel}`;
    const text = button.querySelector('.theme-toggle-text');
    if (text) text.textContent = nextLabel;
  });

  startOrUpdateParticleEngine();
  onChangeListeners.forEach((listener) => listener(getThemeConfig()));
}

export function updateThemeConfig(patch) {
  config = { ...config, ...patch };
  saveConfig();
  applyThemeConfig();
}

export function resetThemeConfig() {
  config = { ...DEFAULT_CONFIG };
  saveConfig();
  applyThemeConfig();
}

export function toggleAppearanceQuick() {
  const current = getResolvedAppearance();
  updateThemeConfig({ appearance: current === 'dark' ? 'light' : 'dark' });
}

export function subscribeThemeChange(listener) {
  onChangeListeners.push(listener);
  return () => {
    onChangeListeners = onChangeListeners.filter((item) => item !== listener);
  };
}

export async function processWallpaperFile(file) {
  if (!file || !file.type.startsWith('image/')) {
    throw new Error('请选择图片文件（JPG、PNG、WebP 等）。');
  }
  if (file.size > 15 * 1024 * 1024) {
    throw new Error('图片文件过大，请选择 15 MB 以内的图片。');
  }
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('无法读取该图片文件。'));
    reader.readAsDataURL(file);
  });

  if (typeof dataUrl !== 'string') throw new Error('图片格式无效。');
  if (file.type === 'image/gif' && dataUrl.length < 2_400_000) return dataUrl;

  const img = await new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('图片解析失败，请更换图片。'));
    image.src = dataUrl;
  });

  const maxSide = 1920;
  let { width, height } = img;
  if (width > maxSide || height > maxSide) {
    const scale = maxSide / Math.max(width, height);
    width = Math.round(width * scale);
    height = Math.round(height * scale);
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0, width, height);
  return canvas.toDataURL('image/jpeg', 0.84);
}

/* Interactive Spotlight Effect on Cards */
export function initSpotlightEffect() {
  let scheduled = false;
  let lastEvent = null;

  const updateCards = () => {
    scheduled = false;
    if (!lastEvent || !config.spotlight || reduceMotionMedia.matches) return;
    const card = lastEvent.target?.closest?.('.stat-card, .insight-card, .panel, .auth-card, .ledger-specimen');
    if (!card) return;
    const rect = card.getBoundingClientRect();
    card.style.setProperty('--mx', `${lastEvent.clientX - rect.left}px`);
    card.style.setProperty('--my', `${lastEvent.clientY - rect.top}px`);
  };

  window.addEventListener('pointermove', (event) => {
    pointerPos = { x: event.clientX, y: event.clientY, active: true };
    lastEvent = event;
    if (!scheduled) {
      scheduled = true;
      window.requestAnimationFrame(updateCards);
    }
  }, { passive: true });

  window.addEventListener('pointerleave', () => {
    pointerPos.active = false;
  });
}

/* Ambient Particle Engine */
function stopParticleEngine() {
  if (animationFrameId !== null) {
    window.cancelAnimationFrame(animationFrameId);
    animationFrameId = null;
  }
  if (canvasResizeObserver) {
    canvasResizeObserver.disconnect();
    canvasResizeObserver = null;
  }
  const canvas = document.getElementById('fx-canvas');
  if (canvas) {
    const ctx = canvas.getContext('2d');
    if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
  }
}

function startOrUpdateParticleEngine() {
  const canvas = document.getElementById('fx-canvas');
  if (!canvas) return;
  const mode = getEffectiveFxMode();
  if (mode === 'off') {
    stopParticleEngine();
    canvas.hidden = true;
    return;
  }
  canvas.hidden = false;
  stopParticleEngine();

  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  let width = window.innerWidth;
  let height = window.innerHeight;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);

  const resize = () => {
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  resize();
  window.addEventListener('resize', resize, { passive: true });
  canvasResizeObserver = { disconnect: () => window.removeEventListener('resize', resize) };

  const count = mode === 'constellation'
    ? Math.min(52, Math.max(24, Math.floor((width * height) / 28000)))
    : mode === 'sakura'
      ? Math.min(34, Math.max(16, Math.floor(width / 46)))
      : Math.min(38, Math.max(18, Math.floor(width / 38)));

  const particles = Array.from({ length: count }, () => createParticle(mode, width, height, true));

  const render = () => {
    const currentMode = getEffectiveFxMode();
    if (currentMode !== mode) return;
    const isDark = getResolvedAppearance() === 'dark';
    ctx.clearRect(0, 0, width, height);

    if (mode === 'sakura') {
      for (const p of particles) {
        p.x += p.vx + Math.sin(p.angle) * 0.35;
        p.y += p.vy;
        p.angle += p.spin;
        if (p.y > height + 20 || p.x > width + 30 || p.x < -30) {
          Object.assign(p, createParticle(mode, width, height, false));
        }
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.angle);
        ctx.fillStyle = isDark ? `rgba(244, 143, 177, ${p.alpha})` : `rgba(236, 118, 152, ${p.alpha})`;
        ctx.beginPath();
        ctx.moveTo(0, -p.size);
        ctx.bezierCurveTo(p.size * 0.9, -p.size * 0.6, p.size * 0.8, p.size * 0.7, 0, p.size * 0.45);
        ctx.bezierCurveTo(-p.size * 0.8, p.size * 0.7, -p.size * 0.9, -p.size * 0.6, 0, -p.size);
        ctx.fill();
        ctx.restore();
      }
    } else if (mode === 'constellation') {
      const nodeColor = isDark ? '56, 189, 248' : '14, 116, 144';
      const maxDist = 135;
      for (let i = 0; i < particles.length; i += 1) {
        const p = particles[i];
        p.x += p.vx;
        p.y += p.vy;
        if (p.x < 0 || p.x > width) p.vx *= -1;
        if (p.y < 0 || p.y > height) p.vy *= -1;

        for (let j = i + 1; j < particles.length; j += 1) {
          const q = particles[j];
          const dx = p.x - q.x;
          const dy = p.y - q.y;
          const dist = Math.hypot(dx, dy);
          if (dist < maxDist) {
            const alpha = (1 - dist / maxDist) * (isDark ? 0.24 : 0.16);
            ctx.strokeStyle = `rgba(${nodeColor}, ${alpha.toFixed(3)})`;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(p.x, p.y);
            ctx.lineTo(q.x, q.y);
            ctx.stroke();
          }
        }

        if (pointerPos.active) {
          const pdx = p.x - pointerPos.x;
          const pdy = p.y - pointerPos.y;
          const pdist = Math.hypot(pdx, pdy);
          if (pdist < 170) {
            const alpha = (1 - pdist / 170) * (isDark ? 0.45 : 0.3);
            ctx.strokeStyle = `rgba(${nodeColor}, ${alpha.toFixed(3)})`;
            ctx.lineWidth = 1.1;
            ctx.beginPath();
            ctx.moveTo(p.x, p.y);
            ctx.lineTo(pointerPos.x, pointerPos.y);
            ctx.stroke();
          }
        }

        ctx.fillStyle = `rgba(${nodeColor}, ${isDark ? 0.55 : 0.42})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx.fill();
      }
    } else {
      // stardust
      const rgb = hexToRgb(config.preset === 'mono' ? config.monoColor : '#389677');
      const color = isDark ? `${Math.min(255, rgb.r + 70)}, ${Math.min(255, rgb.g + 70)}, ${Math.min(255, rgb.b + 70)}` : `${rgb.r}, ${rgb.g}, ${rgb.b}`;
      for (const p of particles) {
        p.x += p.vx;
        p.y += p.vy;
        p.angle += p.spin;
        if (p.y < -12) p.y = height + 12;
        if (p.x < -12) p.x = width + 12;
        if (p.x > width + 12) p.x = -12;
        const pulse = 0.45 + 0.55 * Math.sin(p.angle);
        ctx.fillStyle = `rgba(${color}, ${(p.alpha * pulse).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    animationFrameId = window.requestAnimationFrame(render);
  };

  animationFrameId = window.requestAnimationFrame(render);
}

function createParticle(mode, width, height, randomY) {
  if (mode === 'sakura') {
    return {
      x: Math.random() * width,
      y: randomY ? Math.random() * height : -15,
      vx: 0.35 + Math.random() * 0.65,
      vy: 0.65 + Math.random() * 1.15,
      size: 4 + Math.random() * 5,
      angle: Math.random() * Math.PI * 2,
      spin: (Math.random() - 0.5) * 0.04,
      alpha: 0.25 + Math.random() * 0.35,
    };
  }
  if (mode === 'constellation') {
    return {
      x: Math.random() * width,
      y: Math.random() * height,
      vx: (Math.random() - 0.5) * 0.55,
      vy: (Math.random() - 0.5) * 0.55,
      size: 1.4 + Math.random() * 1.6,
      angle: 0,
      spin: 0,
      alpha: 0.45,
    };
  }
  return {
    x: Math.random() * width,
    y: randomY ? Math.random() * height : height + 10,
    vx: (Math.random() - 0.5) * 0.25,
    vy: -(0.2 + Math.random() * 0.45),
    size: 1.2 + Math.random() * 2.2,
    angle: Math.random() * Math.PI * 2,
    spin: 0.015 + Math.random() * 0.025,
    alpha: 0.18 + Math.random() * 0.28,
  };
}

export function initThemeStudio() {
  config = loadConfig();
  applyThemeConfig();
  darkMedia.addEventListener('change', () => {
    if (config.appearance === 'system') applyThemeConfig();
  });
  reduceMotionMedia.addEventListener('change', () => {
    applyThemeConfig();
  });
  initSpotlightEffect();
}
