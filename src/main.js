'use strict';

/**
 * iCloud 桌面客户端 — Electron shell around the CloudOS web application served
 * by https://www.icloud.com.cn.
 *
 * The remote application stays the single source of truth for account, data and
 * UI. This process only supplies what a browser tab cannot: a persistent
 * identity, native window/tray lifecycle, OS-level downloads, notifications,
 * external-link isolation and deep links.
 */

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const {
  app, BrowserWindow, Menu, shell, dialog, session, screen,
  nativeTheme, ipcMain, Notification
} = require('electron');

// ---------------------------------------------------------------------------
// Identity — must be set before anything reads userData.
// ---------------------------------------------------------------------------
app.setName('iCloud');
app.setPath('userData', path.join(app.getPath('appData'), 'iCloudDesktop'));

const config = require('./config');
const windowState = require('./window-state');
const { buildMenu } = require('./menu');
const { buildTray } = require('./tray');
const { ORIGIN, urlFor, appForUrl, deepLinkTarget } = require('./apps');
const { isInAppUrl, isAppPageUrl, isSafeExternalUrl } = require('./navigation');
const { permissionDecision } = require('./permissions');
const { appUserModelId, aumidIconName, isStaleDevShortcut } = require('./identity');
const downloads = require('./downloads');
const zoom = require('./zoom');
const contextMenu = require('./context-menu');
const { log } = require('./log');

const APP_ID = appUserModelId(app.isPackaged);
const ROOT = path.join(__dirname, '..');
const ICON_PATH = path.join(ROOT, 'assets', 'icon.png');
const ICON_ICO_PATH = path.join(ROOT, 'assets', 'icon.ico');
const TRAY_ICON_PATH = path.join(ROOT, 'assets', 'tray.png');
const PREFS_HTML = path.join(__dirname, 'preferences.html');
const ERROR_HTML = path.join(__dirname, 'error.html');

const HOME = ORIGIN + '/';

let mainWindow = null;
let prefsWindow = null;
let tray = null;
let quitting = false;
let trayHintShown = false;
let startupComplete = false;
let pendingDeepLink = null;
let pendingArgv = null;
let downloadSeq = 0;
const activeDownloads = new Map();
const reservedDownloadPaths = new Set();

// ---------------------------------------------------------------------------
// Chromium configuration
// ---------------------------------------------------------------------------
// The web client autoplays MediaElement previews (Photos, Mail attachments).
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

/**
 * CloudOS feature-detects the browser from navigator.userAgent and rejects or
 * degrades "unsupported" clients. Present the exact Chromium build we ship,
 * under a Chrome identity, so the client sees a first-class Chromium browser
 * rather than an embedded runtime.
 */
function buildUserAgent() {
  const chrome = String(process.versions.chrome || '120.0.0.0').split('.')[0];
  const tokens = 'AppleWebKit/537.36 (KHTML, like Gecko)';
  if (process.platform === 'darwin') {
    return `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${tokens} Chrome/${chrome}.0.0.0 Safari/537.36`;
  }
  if (process.platform === 'linux') {
    return `Mozilla/5.0 (X11; Linux x86_64) ${tokens} Chrome/${chrome}.0.0.0 Safari/537.36`;
  }
  return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${tokens} Chrome/${chrome}.0.0.0 Safari/537.36`;
}

const USER_AGENT = buildUserAgent();
app.userAgentFallback = USER_AGENT;

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------
/**
 * Notifications are referenced until they report close/click/failure: a toast
 * whose JS object has been collected loses its click handler, which would make
 * "下载完成 → 在文件夹中显示" silently do nothing.
 */
const liveNotifications = new Set();

function releaseNotification(notification) {
  liveNotifications.delete(notification);
  if (notification.releaseTimer) {
    clearTimeout(notification.releaseTimer);
    notification.releaseTimer = null;
  }
}

function notify(title, body, onClick) {
  if (config.get('notifications') === false) return;
  if (!Notification.isSupported()) return;

  const notification = new Notification({ title, body, icon: ICON_PATH });
  liveNotifications.add(notification);

  notification.once('click', () => {
    releaseNotification(notification);
    if (onClick) onClick();
  });
  notification.once('close', () => releaseNotification(notification));
  notification.once('failed', () => releaseNotification(notification));

  // Windows does not always report 'close' for a toast the user ignored.
  notification.releaseTimer = setTimeout(() => releaseNotification(notification), 5 * 60 * 1000);
  if (notification.releaseTimer.unref) notification.releaseTimer.unref();

  notification.show();
}

function currentZoom() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    return mainWindow.webContents.getZoomFactor();
  }
  return config.get('zoomFactor');
}

function renderProgressBar() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const progress = downloads.aggregateProgress(activeDownloads.values());
  mainWindow.setProgressBar(progress === null ? -1 : progress, { mode: 'normal' });
}

let progressTimer = null;

/**
 * `updated` fires once per chunk; repainting the taskbar at that rate is wasted
 * native work, so coalesce to ~10 Hz.
 */
function scheduleProgressBar() {
  if (progressTimer) return;
  progressTimer = setTimeout(() => {
    progressTimer = null;
    renderProgressBar();
  }, 100);
}

// ---------------------------------------------------------------------------
// Navigation + window policy
// ---------------------------------------------------------------------------
function childWindowOptions() {
  return {
    width: 1024,
    height: 760,
    minWidth: 420,
    minHeight: 320,
    icon: ICON_PATH,
    autoHideMenuBar: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1c1c1e' : '#ffffff',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
      webviewTag: false,
      backgroundThrottling: false
    }
  };
}

function windowOpenPolicy(details) {
  const url = details.url || 'about:blank';
  if (isInAppUrl(url)) {
    return { action: 'allow', overrideBrowserWindowOptions: childWindowOptions() };
  }
  if (isSafeExternalUrl(url)) {
    shell.openExternal(url).catch(() => {});
  }
  return { action: 'deny' };
}

const policyApplied = new WeakSet();

/**
 * Keeps the window on Apple's origins: everything else is handed to the default
 * browser. Used for fresh navigations *and* server-side redirects — an in-app
 * page that redirects to a foreign host must not be followed inside the shell,
 * otherwise the containment rule only holds for links the user can see.
 */
function containNavigation(event, url) {
  if (isInAppUrl(url)) return;
  event.preventDefault();
  log('navigation blocked', url);
  if (isSafeExternalUrl(url)) {
    shell.openExternal(url).catch(() => {});
  }
}

/**
 * Applies the containment rules to every WebContents the app ever creates,
 * including popups spawned by Apple's sign-in flow. Idempotent: WebContents are
 * visited once from `web-contents-created`.
 */
function applyContentPolicy(contents) {
  if (policyApplied.has(contents)) return;
  policyApplied.add(contents);

  contents.setWindowOpenHandler(windowOpenPolicy);

  contents.on('will-navigate', (event, url) => containNavigation(event, url));

  // Subframe redirects are left alone: Apple's auth iframe may hop between its
  // own hosts, and only the top-level document defines where the window lives.
  contents.on('will-redirect', (event, url, _isInPlace, isMainFrame) => {
    if (isMainFrame !== false) containNavigation(event, url);
  });

  contents.on('will-attach-webview', (event) => event.preventDefault());

  contextMenu.attach(contents);
}

// ---------------------------------------------------------------------------
// Session: permissions, downloads, spellcheck
// ---------------------------------------------------------------------------
function requestOrigin(contents, details, fallback) {
  if (details) {
    if (typeof details.requestingUrl === 'string' && details.requestingUrl) return details.requestingUrl;
    if (typeof details.securityOrigin === 'string' && details.securityOrigin) return details.securityOrigin;
    if (typeof details.requestingOrigin === 'string' && details.requestingOrigin) return details.requestingOrigin;
  }
  if (typeof fallback === 'string' && fallback) return fallback;
  try {
    return contents.getURL();
  } catch {
    return '';
  }
}

function setupSession() {
  const ses = session.defaultSession;
  const notificationsEnabled = () => config.get('notifications') !== false;

  ses.setPermissionRequestHandler((contents, permission, callback, details) => {
    callback(permissionDecision(permission, requestOrigin(contents, details), notificationsEnabled()));
  });

  ses.setPermissionCheckHandler((contents, permission, requestingOrigin, details) =>
    permissionDecision(permission, requestOrigin(contents, details, requestingOrigin), notificationsEnabled())
  );

  ses.on('will-download', onWillDownload);

  try {
    const available = ses.availableSpellCheckerLanguages || [];
    const preferred = ['zh-CN', 'zh-TW', 'en-US', 'en-GB'].filter((l) => available.includes(l));
    if (preferred.length) ses.setSpellCheckerLanguages(preferred);
  } catch {
    /* spellcheck is optional */
  }
}

function onWillDownload(_event, item) {
  const id = ++downloadSeq;
  const filename = downloads.sanitizeFilename(item.getFilename());
  const askWhereToSave = config.get('askWhereToSave') === true;
  const targetPath = askWhereToSave ? '' : downloads.uniquePath(
    app.getPath('downloads'),
    filename,
    reservedDownloadPaths
  );

  if (targetPath) reservedDownloadPaths.add(downloads.pathKey(targetPath));

  if (askWhereToSave) {
    item.setSaveDialogOptions({
      title: '保存文件',
      defaultPath: path.join(app.getPath('downloads'), filename),
      buttonLabel: '保存'
    });
  } else {
    item.setSavePath(targetPath);
  }

  const record = {
    id,
    filename,
    received: 0,
    total: item.getTotalBytes()
  };
  activeDownloads.set(id, record);
  renderProgressBar();
  log('download start', { filename, targetPath: targetPath || '(ask)' });

  item.on('updated', () => {
    record.received = item.getReceivedBytes();
    record.total = item.getTotalBytes();
    scheduleProgressBar();
  });

  item.once('done', (_e, state) => {
    activeDownloads.delete(id);
    if (targetPath) reservedDownloadPaths.delete(downloads.pathKey(targetPath));
    renderProgressBar();
    const savePath = item.getSavePath() || targetPath;
    log('download done', { filename, state, savePath });

    if (state === 'completed') {
      notify('下载完成', filename, () => {
        if (savePath) shell.showItemInFolder(savePath);
      });
    } else if (state === 'interrupted') {
      notify('下载失败', filename + ' 未能完成下载');
    }
  });
}

// ---------------------------------------------------------------------------
// Zoom
// ---------------------------------------------------------------------------
let zoomPersistTimer = null;

function clearZoomPersist() {
  if (!zoomPersistTimer) return;
  clearTimeout(zoomPersistTimer);
  zoomPersistTimer = null;
}

function persistZoom(factor) {
  const clamped = zoom.clampZoom(factor);
  if (Math.abs(clamped - config.get('zoomFactor')) > 0.001) {
    config.set({ zoomFactor: clamped });
  }
}

/**
 * Ctrl+wheel emits one `zoom-changed` event per notch. Writing settings on
 * every event turns a gesture into a burst of JSON writes; coalesce it.
 */
function scheduleZoomPersist() {
  if (zoomPersistTimer) clearTimeout(zoomPersistTimer);
  zoomPersistTimer = setTimeout(() => {
    zoomPersistTimer = null;
    if (!mainWindow || mainWindow.isDestroyed()) return;
    try {
      persistZoom(mainWindow.webContents.getZoomFactor());
    } catch {
      /* window torn down between the timer and the read */
    }
  }, 200);
}

/** Flushes a pending wheel-zoom change before the settings file is written. */
function flushZoom() {
  if (!zoomPersistTimer) return;
  clearZoomPersist();
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    persistZoom(mainWindow.webContents.getZoomFactor());
  } catch {
    /* quitting */
  }
}

function applyZoom(factor) {
  clearZoomPersist();
  const clamped = zoom.clampZoom(factor);
  config.set({ zoomFactor: clamped });
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.setZoomFactor(clamped);
  }
}

function zoomBy(direction) {
  applyZoom(zoom.stepZoom(currentZoom(), direction));
}

// ---------------------------------------------------------------------------
// History navigation
// ---------------------------------------------------------------------------
function navHistory() {
  if (!mainWindow || mainWindow.isDestroyed()) return null;
  return mainWindow.webContents.navigationHistory || null;
}

function goBack() {
  const history = navHistory();
  try {
    if (history && history.canGoBack()) history.goBack();
  } catch {
    /* window torn down mid-navigation */
  }
}

function goForward() {
  const history = navHistory();
  try {
    if (history && history.canGoForward()) history.goForward();
  } catch {
    /* window torn down mid-navigation */
  }
}

/** Greys out the menu entries when there is nowhere to go. */
function updateNavState() {
  const menu = Menu.getApplicationMenu();
  if (!menu) return;

  const history = navHistory();
  let back = false;
  let forward = false;
  try {
    back = !!history && history.canGoBack();
    forward = !!history && history.canGoForward();
  } catch {
    /* destroyed */
  }

  const backItem = menu.getMenuItemById('nav-back');
  const forwardItem = menu.getMenuItemById('nav-forward');
  if (backItem) backItem.enabled = back;
  if (forwardItem) forwardItem.enabled = forward;
}

// ---------------------------------------------------------------------------
// Main window
// ---------------------------------------------------------------------------
function startUrl() {
  if (config.get('startPage') === 'last') {
    const last = config.get('lastUrl');
    // Only real CloudOS pages are resumable; an auth iframe URL or a blob
    // document would open as a dead or misleading startup page.
    if (isAppPageUrl(last)) return last;
  }
  return HOME;
}

function createMainWindow(initialUrl) {
  const restored = windowState.restore(config.get('bounds'));
  log('createMainWindow', { restored, stored: config.get('bounds'), maximized: config.get('maximized') });

  mainWindow = new BrowserWindow({
    ...restored,
    minWidth: windowState.MIN_WIDTH,
    minHeight: windowState.MIN_HEIGHT,
    show: false,
    title: 'iCloud',
    icon: ICON_PATH,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1c1c1e' : '#ffffff',
    titleBarStyle: 'default',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
      backgroundThrottling: false,
      webviewTag: false,
      safeDialogs: true,
      zoomFactor: config.get('zoomFactor')
    }
  });

  mainWindow.once('ready-to-show', () => {
    if (config.get('maximized')) mainWindow.maximize();
    mainWindow.show();
    mainWindow.focus();
    log('ready-to-show', { visible: mainWindow.isVisible(), bounds: mainWindow.getBounds() });
  });

  mainWindow.on('show', () => log('window show', mainWindow.getBounds()));
  mainWindow.on('hide', () => log('window hide'));
  mainWindow.on('minimize', () => log('window minimize'));
  mainWindow.on('restore', () => log('window restore'));

  mainWindow.webContents.on('did-finish-load', () => {
    mainWindow.webContents.setZoomFactor(config.get('zoomFactor'));
    updateNavState();
  });

  mainWindow.webContents.on('did-create-window', (child) => {
    if (child.removeMenu) child.removeMenu();
  });

  mainWindow.webContents.on('did-navigate', (_e, url, httpResponseCode) => {
    updateNavState();
    if (httpResponseCode >= 400) return;
    rememberUrl(url);
  });

  mainWindow.webContents.on('did-navigate-in-page', (_e, url, isMainFrame) => {
    updateNavState();
    if (isMainFrame) rememberUrl(url);
  });

  // Ctrl+wheel zoom is applied by Chromium itself. Record whatever level it
  // lands on so the next launch starts there — the same promise the keyboard
  // and menu zoom make.
  mainWindow.webContents.on('zoom-changed', scheduleZoomPersist);

  mainWindow.webContents.on('page-title-updated', (event, title) => {
    event.preventDefault();
    const app = appForUrl(mainWindow.webContents.getURL());
    const suffix = app && app.id !== 'home' ? ' — ' + app.label : '';
    mainWindow.setTitle((title || 'iCloud') + suffix);
  });

  mainWindow.webContents.on('did-fail-load', (_e, code, description, validatedUrl, isMainFrame) => {
    if (!isMainFrame) return;
    if (code === -3) return; // ERR_ABORTED: navigation superseded, not a failure
    if (!validatedUrl || validatedUrl.startsWith('file:')) return;
    const current = mainWindow.webContents.getURL();
    if (current.startsWith('file:')) return;
    mainWindow
      .loadFile(ERROR_HTML, {
        query: { code: String(code), desc: description || '', url: validatedUrl }
      })
      .catch(() => {
        /* the window is gone or already navigating elsewhere */
      });
  });

  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    const options = {
      type: 'error',
      title: 'iCloud 遇到了问题',
      message: '页面进程意外退出。',
      detail: `原因：${details.reason}`,
      buttons: ['重新加载', '退出'],
      defaultId: 0,
      cancelId: 1
    };
    const choice = dialog.showMessageBoxSync(mainWindow, options);
    if (choice === 0) mainWindow.webContents.reload();
    else app.quit();
  });

  // Never let a page-level "unsaved changes" prompt trap the window.
  mainWindow.webContents.on('will-prevent-unload', (event) => {
    event.preventDefault();
  });

  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;

    // F5 / Shift+F5 — muscle memory from every browser; the menu only exposes
    // the Ctrl+R variants.
    if (input.key === 'F5' && !input.control && !input.meta && !input.alt) {
      event.preventDefault();
      if (input.shift) mainWindow.webContents.reloadIgnoringCache();
      else mainWindow.webContents.reload();
      return;
    }

    const ctrl = input.control || input.meta;
    if (!ctrl || input.alt) return;

    if (input.key === '=' || input.key === '+') {
      event.preventDefault();
      zoomBy(1);
    } else if (input.key === '-' || input.key === '_') {
      event.preventDefault();
      zoomBy(-1);
    } else if (input.key === '0') {
      event.preventDefault();
      applyZoom(1);
    }
  });

  // Mouse side buttons (back/forward) — Windows delivers them as app commands.
  mainWindow.on('app-command', (_event, command) => {
    if (command === 'browser-backward') goBack();
    else if (command === 'browser-forward') goForward();
  });

  mainWindow.on('close', (event) => {
    if (quitting) return;
    if (config.get('closeToTray') !== false) {
      event.preventDefault();
      mainWindow.hide();
      showTrayHint();
      return;
    }
    quitting = true;
    app.quit();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  windowState.track(mainWindow, ({ bounds, maximized }) => {
    config.set({ bounds, maximized });
  });

  mainWindow.loadURL(initialUrl || startUrl()).catch(() => {
    // did-fail-load renders the offline page; aborting a superseded load is
    // also expected, so the rejection itself needs no handling.
  });
}

function rememberUrl(url) {
  if (!isAppPageUrl(url)) return;
  if (url === config.get('lastUrl')) return;
  config.set({ lastUrl: url });
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  if (!mainWindow.isVisible()) mainWindow.show();
  mainWindow.focus();
}

function showTrayHint() {
  if (trayHintShown) return;
  trayHintShown = true;
  notify('iCloud 仍在后台运行', '应用已最小化到托盘，同步与通知会继续工作。');
}

// ---------------------------------------------------------------------------
// Preferences window
// ---------------------------------------------------------------------------
/**
 * The settings window has a fixed layout, but a fixed 780 px height does not
 * fit a 768 px laptop screen — clamp it to the work area and let the content
 * area scroll instead.
 */
function prefsBounds() {
  const { workAreaSize } = screen.getPrimaryDisplay();
  return {
    width: Math.min(540, Math.max(420, (workAreaSize.width || 540) - 80)),
    height: Math.min(780, Math.max(420, (workAreaSize.height || 780) - 100))
  };
}

function openPreferences() {
  try {
    if (prefsWindow && !prefsWindow.isDestroyed()) {
      if (prefsWindow.isMinimized()) prefsWindow.restore();
      prefsWindow.show();
      prefsWindow.focus();
      return;
    }

    log('openPreferences');

    prefsWindow = new BrowserWindow({
      ...prefsBounds(),
      resizable: false,
      maximizable: false,
      fullscreenable: false,
      title: 'iCloud 桌面版设置',
      icon: ICON_PATH,
      show: false,
      autoHideMenuBar: true,
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#1c1c1e' : '#f5f5f7',
      webPreferences: {
        preload: path.join(__dirname, 'preferences-preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true
      }
    });

    if (prefsWindow.removeMenu) prefsWindow.removeMenu();
    prefsWindow.loadFile(PREFS_HTML).catch((err) => log('preferences load failed', err));
    prefsWindow.once('ready-to-show', () => prefsWindow.show());
    prefsWindow.on('closed', () => {
      prefsWindow = null;
    });
  } catch (err) {
    log('openPreferences failed', err);
  }
}

function applyLoginItem(enabled) {
  if (process.platform !== 'win32' && process.platform !== 'darwin') return;
  const settings = { openAtLogin: !!enabled };
  if (!app.isPackaged) {
    settings.path = process.execPath;
    settings.args = [path.resolve(ROOT)];
  }
  try {
    app.setLoginItemSettings(settings);
  } catch (err) {
    log('login item update failed', err);
  }
}

/**
 * A desktop shell has no terminal, so unexpected main-process errors are logged
 * instead of silently killing the app.
 */
function mountCrashLogging() {
  process.on('uncaughtException', (err) => log('uncaughtException', err));
  process.on('unhandledRejection', (reason) => log('unhandledRejection', reason));
}

function registerIpc() {
  ipcMain.handle('settings:get', () => ({
    settings: config.all(),
    meta: {
      version: app.getVersion(),
      chrome: String(process.versions.chrome || '').split('.')[0],
      electron: process.versions.electron,
      platform: process.platform + ' ' + process.arch
    }
  }));

  ipcMain.handle('settings:set', (_event, patch) => {
    const allowed = {};
    if (!patch || typeof patch !== 'object') return config.all();

    if (typeof patch.startPage === 'string') allowed.startPage = patch.startPage === 'home' ? 'home' : 'last';
    if (typeof patch.closeToTray === 'boolean') allowed.closeToTray = patch.closeToTray;
    if (typeof patch.notifications === 'boolean') allowed.notifications = patch.notifications;
    if (typeof patch.askWhereToSave === 'boolean') allowed.askWhereToSave = patch.askWhereToSave;
    if (typeof patch.launchAtLogin === 'boolean') {
      allowed.launchAtLogin = patch.launchAtLogin;
      applyLoginItem(patch.launchAtLogin);
    }
    if (Number.isFinite(patch.zoomFactor)) allowed.zoomFactor = patch.zoomFactor;

    const next = config.set(allowed);
    if (allowed.zoomFactor !== undefined) applyZoom(allowed.zoomFactor);
    return next;
  });

  ipcMain.handle('app:clear-data', async () => {
    // Signing the user out is irreversible from the app's point of view, so it
    // always goes through an explicit confirmation instead of a single click.
    const parent = prefsWindow && !prefsWindow.isDestroyed() ? prefsWindow : mainWindow;
    const options = {
      type: 'warning',
      title: '清除网站数据',
      message: '要清除全部网站数据吗？',
      detail: 'Cookie、缓存与本地存储会被删除，iCloud 将退出登录，需要重新验证账户。',
      buttons: ['取消', '清除'],
      defaultId: 0,
      cancelId: 0,
      noLink: true
    };
    const { response } = parent
      ? await dialog.showMessageBox(parent, options)
      : await dialog.showMessageBox(options);
    if (response !== 1) return { ok: false, canceled: true };

    try {
      const ses = session.defaultSession;
      await ses.clearStorageData();
      await ses.clearCache();
      await ses.clearAuthCache();
      await ses.clearHostResolverCache();
      config.set({ lastUrl: '' });
      log('site data cleared');
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.loadURL(HOME).catch(() => {});
      return { ok: true };
    } catch (err) {
      log('clear-data failed', err);
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('prefs:close', () => {
    if (prefsWindow && !prefsWindow.isDestroyed()) prefsWindow.close();
  });
}

// ---------------------------------------------------------------------------
// Actions shared by menu + tray
// ---------------------------------------------------------------------------
const actions = {
  showWindow: () => showMainWindow(),

  goBack: () => goBack(),

  goForward: () => goForward(),

  openApp(id) {
    showMainWindow();
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const target = urlFor(id);
    const current = mainWindow.webContents.getURL();
    try {
      const currentPath = new URL(current).pathname.replace(/\/+$/, '') || '/';
      const targetPath = new URL(target).pathname.replace(/\/+$/, '') || '/';
      if (currentPath === targetPath) return;
    } catch {
      /* about:blank or file: — fall through to navigation */
    }
    mainWindow.loadURL(target).catch(() => {});
  },

  openInBrowser() {
    shell.openExternal(ORIGIN).catch(() => {});
  },

  openExternal(url) {
    if (isSafeExternalUrl(url)) shell.openExternal(url).catch(() => {});
  },

  openDownloadsFolder() {
    shell.openPath(app.getPath('downloads')).catch(() => {});
  },

  reload() {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.reload();
  },

  forceReload() {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.reloadIgnoringCache();
  },

  setZoom(factor) {
    applyZoom(factor);
  },

  zoomBy(direction) {
    zoomBy(direction);
  },

  toggleFullScreen() {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.setFullScreen(!mainWindow.isFullScreen());
  },

  toggleDevTools() {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.toggleDevTools();
  },

  sendKey(key, modifiers = {}) {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const input = {
      type: 'keyDown',
      key,
      code: 'Key' + key.toUpperCase(),
      control: !!modifiers.control,
      shift: !!modifiers.shift,
      alt: !!modifiers.alt,
      meta: !!modifiers.meta
    };
    mainWindow.webContents.sendInputEvent(input);
    mainWindow.webContents.sendInputEvent({ ...input, type: 'keyUp' });
  },

  closeWindow() {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
  },

  hideToTray() {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.hide();
    showTrayHint();
  },

  openPreferences,

  about() {
    const options = {
      type: 'info',
      title: '关于 iCloud 桌面版',
      message: 'iCloud 桌面版',
      detail: [
        `版本 ${app.getVersion()}`,
        `Chromium ${process.versions.chrome}`,
        `Electron ${process.versions.electron}`,
        `Node ${process.versions.node}`,
        '',
        'iCloud 网页版（www.icloud.com.cn）的桌面外壳。',
        '账户、数据与界面均由 Apple 的 CloudOS 提供，本应用不代管任何凭据。'
      ].join('\n'),
      buttons: ['好']
    };
    // `showMessageBox(undefined, options)` is not a valid overload: without a
    // live parent window the options object has to be the only argument.
    const box =
      mainWindow && !mainWindow.isDestroyed()
        ? dialog.showMessageBox(mainWindow, options)
        : dialog.showMessageBox(options);
    box.catch(() => {});
  },

  quit() {
    quitting = true;
    app.quit();
  }
};

// ---------------------------------------------------------------------------
// Deep links: icloud://photos, icloud://mail, ...
// ---------------------------------------------------------------------------
function handleDeepLink(rawUrl) {
  const id = deepLinkTarget(rawUrl);
  if (!id) return false;
  actions.openApp(id);
  return true;
}

/** Extracts the first `icloud://` route from this process' command line. */
function deepLinkFromArgv(argv) {
  for (const arg of argv || []) {
    const id = deepLinkTarget(String(arg));
    if (id) return id;
  }
  return null;
}

function registerProtocolClient() {
  try {
    const args = process.defaultApp && process.argv.length >= 2 ? [path.resolve(process.argv[1])] : [];
    const exe = process.defaultApp ? process.execPath : undefined;

    // Rewriting HKCU\Software\Classes\icloud on every launch is pointless work:
    // the handler only changes when the executable itself moves.
    const registered = exe
      ? app.isDefaultProtocolClient('icloud', exe, args)
      : app.isDefaultProtocolClient('icloud');
    if (registered) return;

    if (exe) app.setAsDefaultProtocolClient('icloud', exe, args);
    else app.setAsDefaultProtocolClient('icloud');
    log('protocol registered', { exe: exe || process.execPath });
  } catch (err) {
    log('protocol registration failed', err);
  }
}

function consumeArgv(argv, { deepLinks = true } = {}) {
  const list = (argv || []).map((a) => String(a));
  if (list.some((a) => a.toLowerCase() === '--preferences')) {
    openPreferences();
  }
  if (!deepLinks) return false;
  for (const arg of list) {
    if (arg.toLowerCase().startsWith('icloud://')) {
      handleDeepLink(arg);
      return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// Windows app identity
// ---------------------------------------------------------------------------
/**
 * A development run used to share the production AppUserModelID. A manually
 * created Start Menu shortcut (`Electron.lnk` → electron.exe) then claimed the
 * installed app's taskbar group, so Windows drew the Electron atom and label
 * instead of iCloud's cloud. Remove only that exact stale shape; shortcuts that
 * point anywhere else are left alone.
 *
 * Returns true when a shortcut was removed. Explorer reads Start Menu
 * shortcuts while the taskbar button is created, so the icon may keep the old
 * identity until the next launch; the caller restarts once in that case.
 */
function removeStaleDevShortcut() {
  if (process.platform !== 'win32' || !app.isPackaged) return false;

  const link = path.join(
    app.getPath('appData'),
    'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Electron.lnk'
  );

  try {
    if (!fs.existsSync(link)) return false;
    const details = shell.readShortcutLink(link);
    if (!isStaleDevShortcut(details)) return false;
    fs.unlinkSync(link);
    log('removed stale dev shortcut', { link, target: details.target });
    return true;
  } catch (err) {
    log('stale dev shortcut cleanup failed', err);
    return false;
  }
}

/**
 * Keeps the AUMID icon outside every build directory. A development build used
 * to point `IconUri` at `dist\...\iCloud.exe`; after `dist/` was cleaned up the
 * toast icon broke. A versioned copy under userData is valid no matter which
 * copy of the app is running, and a new file name sidesteps Explorer's icon
 * cache when the artwork changes.
 */
function aumidIconFile() {
  return path.join(app.getPath('userData'), aumidIconName(app.getVersion()));
}

function writeAumidIcon() {
  const target = aumidIconFile();
  const dir = path.dirname(target);
  const name = path.basename(target);

  try {
    fs.mkdirSync(dir, { recursive: true });
    if (!fs.existsSync(target)) {
      // readFile/writeFile go through Electron's asar layer; the source lives
      // inside app.asar in both the installer and the portable build.
      const tmp = `${target}.tmp`;
      fs.writeFileSync(tmp, fs.readFileSync(ICON_ICO_PATH));
      fs.renameSync(tmp, target);
    }

    for (const entry of fs.readdirSync(dir)) {
      if (entry !== name && /^app-icon-.*\.ico$/.test(entry)) {
        try { fs.unlinkSync(path.join(dir, entry)); } catch { /* in use */ }
      }
    }
    return target;
  } catch (err) {
    log('aumid icon copy failed', err);
    return null;
  }
}

/**
 * Repoints an AUMID registration left by an earlier build at the current icon.
 * Once per version is enough; the icon file name changes with the version.
 */
function repairAppIdIcon() {
  if (process.platform !== 'win32' || !app.isPackaged) return;
  const current = config.get('aumidIconVersion') === app.getVersion();
  if (current && fs.existsSync(aumidIconFile())) return;

  const icon = writeAumidIcon() || process.execPath;
  const key = `HKCU\\Software\\Classes\\AppUserModelId\\${APP_ID}`;
  const done = () => config.set({ aumidIconVersion: app.getVersion() });

  execFile('reg.exe', ['query', key], { windowsHide: true }, (queryError) => {
    if (queryError) {
      // Windows creates the key from the installed shortcut when the first
      // toast fires; without a key there is nothing stale to repair.
      done();
      return;
    }

    const values = [
      ['DisplayName', 'iCloud'],
      ['IconUri', icon]
    ];
    let pending = values.length;

    for (const [name, value] of values) {
      execFile(
        'reg.exe',
        ['add', key, '/v', name, '/t', 'REG_SZ', '/d', value, '/f'],
        { windowsHide: true },
        (addError) => {
          if (addError) log('aumid icon repair failed', addError);
          if (--pending === 0) {
            done();
            log('aumid icon repaired', { icon });
          }
        }
      );
    }
  });
}

// ---------------------------------------------------------------------------
// App lifecycle
// ---------------------------------------------------------------------------
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  log('single instance lock not acquired, quitting');
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    log('second-instance', argv.slice(1));
    // A second launch can race the first window/session setup. Queue it so the
    // startup sequence builds exactly one window against a fully configured
    // session.
    if (!startupComplete) {
      pendingArgv = argv;
      return;
    }
    showMainWindow();
    consumeArgv(argv);
  });

  app.on('open-url', (event, url) => {
    event.preventDefault();
    // macOS may deliver a URL before `ready` or while the startup sequence is
    // still installing the session; opening a window then would run against a
    // half-configured app and can leave a duplicate window behind.
    if (!startupComplete) {
      pendingDeepLink = url;
      return;
    }
    handleDeepLink(url);
  });

  app
    .whenReady()
    .then(() => {
      log('ready', {
        version: app.getVersion(),
        electron: process.versions.electron,
        chrome: process.versions.chrome,
        userData: app.getPath('userData'),
        argv: process.argv.slice(1)
      });
      config.load();
      mountCrashLogging();
      if (removeStaleDevShortcut()) {
        // The stale shortcut is gone, but Explorer already cached its icon for
        // this AUMID. Restarting before any window exists picks up the clean
        // identity on the first launch after upgrading.
        log('restarting to refresh taskbar identity');
        app.relaunch();
        app.exit(0);
        return;
      }
      repairAppIdIcon();
      app.setAppUserModelId(APP_ID);
      registerIpc();
      setupSession();
      registerProtocolClient();

      Menu.setApplicationMenu(buildMenu(actions));
      updateNavState(); // nothing to go back to until the first page loads

      tray = buildTray({ iconPath: TRAY_ICON_PATH, actions });
      log('tray created');

      if (config.get('launchAtLogin')) applyLoginItem(true);

      // A protocol launch (`iCloud.exe icloud://photos`, or macOS delivering
      // `open-url` before ready) should navigate straight to the target:
      // loading the home/restored page first would start a second, visible
      // navigation for the same window.
      const pendingId = pendingDeepLink ? deepLinkTarget(pendingDeepLink) : null;
      pendingDeepLink = null;
      const startupId = pendingId || deepLinkFromArgv(process.argv);
      createMainWindow(startupId ? urlFor(startupId) : undefined);
      consumeArgv(process.argv, { deepLinks: false });

      if (pendingArgv) {
        const argv = pendingArgv;
        pendingArgv = null;
        showMainWindow();
        consumeArgv(argv);
      }

      startupComplete = true;

      app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
        else showMainWindow();
      });
    })
    .catch((err) => {
      log('startup failed', err);
      try {
        dialog.showErrorBox('iCloud 启动失败', (err && err.message) || String(err));
      } catch {
        /* no display server / dialog unavailable */
      }
      app.quit();
    });

  app.on('before-quit', () => {
    quitting = true;
    flushZoom();
    config.flush();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' && quitting) app.quit();
  });

  app.on('web-contents-created', (_event, contents) => {
    applyContentPolicy(contents);
  });

  app.on('will-quit', () => {
    config.flush();
    if (tray) {
      tray.destroy();
      tray = null;
    }
  });
}
