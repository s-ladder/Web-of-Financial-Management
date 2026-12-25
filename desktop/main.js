import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, net, session, shell } from 'electron';

const desktopRoot = path.dirname(fileURLToPath(import.meta.url));
const PRIMARY_CLOUD_URL = 'https://myfinancial3942.site/';
const FALLBACK_CLOUD_URL = 'https://fencun-ledger.onrender.com/';
const CLOUD_URLS = [PRIMARY_CLOUD_URL, FALLBACK_CLOUD_URL];
let activeCloudUrl = PRIMARY_CLOUD_URL;

if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

let mainWindow = null;
let localServer = null;
let localDb = null;
let localUrl = '';
let settings = { mode: 'local', bounds: { width: 1240, height: 820 } };

function settingsPath() {
  return path.join(app.getPath('userData'), 'desktop-settings.json');
}

function loadSettings() {
  try {
    if (existsSync(settingsPath())) {
      const parsed = JSON.parse(readFileSync(settingsPath(), 'utf8'));
      settings = {
        mode: parsed?.mode === 'cloud' ? 'cloud' : 'local',
        bounds: {
          width: Math.max(920, Number(parsed?.bounds?.width) || 1240),
          height: Math.max(620, Number(parsed?.bounds?.height) || 820),
          x: Number.isFinite(parsed?.bounds?.x) ? parsed.bounds.x : undefined,
          y: Number.isFinite(parsed?.bounds?.y) ? parsed.bounds.y : undefined,
          maximized: Boolean(parsed?.bounds?.maximized),
        },
      };
    }
  } catch {
    settings = { mode: 'local', bounds: { width: 1240, height: 820 } };
  }
}

function saveSettings() {
  try {
    mkdirSync(app.getPath('userData'), { recursive: true });
    writeFileSync(settingsPath(), JSON.stringify(settings, null, 2), 'utf8');
  } catch { /* ignore */ }
}

function resolveRuntimePaths() {
  const appPath = app.getAppPath();
  const stagedServerApp = path.join(appPath, 'staged', 'server', 'app.js');
  const directServerApp = path.join(path.dirname(desktopRoot), 'server', 'app.js');
  const serverAppPath = existsSync(stagedServerApp) ? stagedServerApp : directServerApp;

  const unpackedPublic = path.join(process.resourcesPath || '', 'app.asar.unpacked', 'staged', 'public');
  const stagedPublic = path.join(appPath, 'staged', 'public');
  const directPublic = path.join(path.dirname(desktopRoot), 'public');
  const publicDir = app.isPackaged && existsSync(unpackedPublic)
    ? unpackedPublic
    : existsSync(stagedPublic)
      ? stagedPublic
      : directPublic;

  return { serverAppPath, publicDir };
}

async function startEmbeddedServer() {
  if (localUrl) return localUrl;
  const { serverAppPath, publicDir } = resolveRuntimePaths();
  const { createApp } = await import(pathToFileURL(serverAppPath).href);
  const databasePath = path.join(app.getPath('userData'), 'fencun-ledger.sqlite');
  const expressApp = await createApp({
    databasePath,
    databaseUrl: '',
    demoMode: false,
    allowLocalSqlite: true,
    publicDir,
  });
  localDb = expressApp.locals.database;
  localServer = expressApp.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    localServer.once('listening', resolve);
    localServer.once('error', reject);
  });
  localUrl = `http://127.0.0.1:${localServer.address().port}/`;
  return localUrl;
}

function isCloudUrl(url) {
  return CLOUD_URLS.some((prefix) => String(url || '').startsWith(prefix));
}

async function probeCloudEndpoint(baseUrl, timeoutMs) {
  try {
    const response = await net.fetch(`${baseUrl}api/health`, {
      method: 'GET',
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    });
    return response.status < 500;
  } catch {
    return false;
  }
}

async function resolveReachableCloudUrl() {
  const primaryProbe = probeCloudEndpoint(PRIMARY_CLOUD_URL, 3500);
  const fallbackProbe = probeCloudEndpoint(FALLBACK_CLOUD_URL, 10000);
  if (await primaryProbe) {
    activeCloudUrl = PRIMARY_CLOUD_URL;
    return activeCloudUrl;
  }
  if (await fallbackProbe) {
    activeCloudUrl = FALLBACK_CLOUD_URL;
    return activeCloudUrl;
  }
  activeCloudUrl = FALLBACK_CLOUD_URL;
  return activeCloudUrl;
}

async function currentTargetUrl() {
  return settings.mode === 'cloud' ? resolveReachableCloudUrl() : localUrl;
}

function setupDownloadHandler(ses) {
  ses.on('will-download', (_event, item) => {
    const filename = item.getFilename() || 'fencun-export.csv';
    item.setSaveDialogOptions({
      title: '保存分寸账本文件',
      defaultPath: path.join(app.getPath('downloads'), filename),
    });
  });
}

async function createMainWindow() {
  loadSettings();
  await startEmbeddedServer();

  const isDark = nativeTheme.shouldUseDarkColors;
  const initialBg = isDark ? '#0b1118' : '#f7f9fb';
  const iconPath = path.join(desktopRoot, 'assets', 'icon.ico');

  Menu.setApplicationMenu(null);
  setupDownloadHandler(session.defaultSession);

  mainWindow = new BrowserWindow({
    width: settings.bounds.width,
    height: settings.bounds.height,
    x: settings.bounds.x,
    y: settings.bounds.y,
    minWidth: 920,
    minHeight: 620,
    show: false,
    title: '分寸账本',
    icon: existsSync(iconPath) ? iconPath : undefined,
    backgroundColor: initialBg,
    autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#00000000',
      symbolColor: isDark ? '#e6edf3' : '#1f2328',
      height: 38,
    },
    webPreferences: {
      preload: path.join(desktopRoot, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  if (settings.bounds.maximized) mainWindow.maximize();

  let shown = false;
  const ensureShown = () => {
    if (shown || !mainWindow || mainWindow.isDestroyed()) return;
    shown = true;
    mainWindow.show();
  };
  mainWindow.once('ready-to-show', ensureShown);
  setTimeout(ensureShown, 700);

  const persistBounds = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const maximized = mainWindow.isMaximized();
    if (!maximized) {
      const b = mainWindow.getBounds();
      settings.bounds = { width: b.width, height: b.height, x: b.x, y: b.y, maximized: false };
    } else {
      settings.bounds.maximized = true;
    }
    saveSettings();
  };
  mainWindow.on('resize', persistBounds);
  mainWindow.on('move', persistBounds);

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    const allowedLocal = url.startsWith(localUrl);
    if (!allowedLocal && !isCloudUrl(url)) {
      event.preventDefault();
      if (url.startsWith('https://')) shell.openExternal(url);
    }
  });

  mainWindow.webContents.on('did-fail-load', async (_event, errorCode, errorDescription, validatedURL) => {
    if (errorCode === -3 || !mainWindow || mainWindow.isDestroyed()) return;
    if (validatedURL.startsWith(PRIMARY_CLOUD_URL)) {
      activeCloudUrl = FALLBACK_CLOUD_URL;
      mainWindow.loadURL(FALLBACK_CLOUD_URL);
      return;
    }
    if (isCloudUrl(validatedURL)) {
      const choice = await dialog.showMessageBox(mainWindow, {
        type: 'warning',
        title: '无法连接云端账本',
        message: '当前无法连接到云端服务（主域名及备用节点均不可达）。',
        detail: `网络信息：${errorDescription}。你可以切换至本机离线 SQLite 账本继续记账，或稍后重试。`,
        buttons: ['切换本地离线账本', '重试连接'],
        defaultId: 0,
        cancelId: 0,
      });
      if (choice.response === 0) {
        settings.mode = 'local';
        saveSettings();
        mainWindow.loadURL(localUrl);
      } else {
        mainWindow.loadURL(await resolveReachableCloudUrl());
      }
    }
  });

  await mainWindow.loadURL(await currentTargetUrl());
}

ipcMain.handle('desktop:get-info', () => ({
  mode: settings.mode,
  cloudUrl: activeCloudUrl,
  cloudUrls: CLOUD_URLS,
  dataDir: app.getPath('userData'),
  version: app.getVersion(),
}));

ipcMain.handle('desktop:switch-mode', async (_event, nextMode) => {
  const mode = nextMode === 'cloud' ? 'cloud' : 'local';
  const currentUrl = mainWindow?.webContents.getURL() || '';
  if (mode === settings.mode && (mode === 'cloud' ? isCloudUrl(currentUrl) : currentUrl.startsWith(localUrl))) {
    return mode;
  }
  settings.mode = mode;
  saveSettings();
  if (mainWindow && !mainWindow.isDestroyed()) {
    await mainWindow.loadURL(await currentTargetUrl());
  }
  return mode;
});

ipcMain.handle('desktop:open-data-dir', () => shell.openPath(app.getPath('userData')));

ipcMain.on('desktop:set-titlebar-theme', (_event, theme) => {
  if (!mainWindow || mainWindow.isDestroyed() || !theme) return;
  try {
    nativeTheme.themeSource = theme.isDark ? 'dark' : 'light';
    if (typeof mainWindow.setTitleBarOverlay === 'function') {
      mainWindow.setTitleBarOverlay({
        color: '#00000000',
        symbolColor: theme.symbolColor || (theme.isDark ? '#e6edf3' : '#1f2328'),
        height: 38,
      });
    }
    if (theme.color) mainWindow.setBackgroundColor(theme.color);
  } catch { /* ignore */ }
});

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

app.whenReady().then(createMainWindow).catch((error) => {
  console.error('Desktop startup error:', error);
  dialog.showErrorBox('分寸账本启动失败', String(error?.message || error));
  app.quit();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('will-quit', () => {
  if (localServer) {
    try { localServer.close(); } catch { /* ignore */ }
  }
  if (localDb) {
    try { localDb.close(); } catch { /* ignore */ }
  }
});
