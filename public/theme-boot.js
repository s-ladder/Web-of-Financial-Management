(() => {
  const STORAGE_KEY = 'fencun_theme_studio_v1';
  const LEGACY_KEY = 'fencun_theme';
  const root = document.documentElement;
  let cfg = { appearance: 'system', preset: 'minimal', glass: true, spotlight: true };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      cfg = { ...cfg, ...JSON.parse(raw) };
    } else {
      const legacy = window.localStorage.getItem(LEGACY_KEY);
      if (legacy === 'light' || legacy === 'dark') cfg.appearance = legacy;
    }
  } catch {
    // Ignore storage access errors
  }
  const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  const resolved = cfg.appearance === 'light' || cfg.appearance === 'dark'
    ? cfg.appearance
    : (prefersDark ? 'dark' : 'light');
  if (cfg.appearance === 'light' || cfg.appearance === 'dark') root.dataset.theme = cfg.appearance;
  root.dataset.resolvedTheme = resolved;
  root.dataset.preset = cfg.preset || 'minimal';
  root.dataset.glass = cfg.glass === false ? 'false' : 'true';
  root.dataset.spotlight = cfg.spotlight === false ? 'false' : 'true';
  root.dataset.hasWallpaper = cfg.wallpaperType && cfg.wallpaperType !== 'none' ? 'true' : 'false';
})();
