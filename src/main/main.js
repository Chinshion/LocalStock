const path = require('path');
const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  globalShortcut,
  ipcMain,
  nativeImage,
  powerMonitor,
  screen
} = require('electron');

const { ConfigStore } = require('./store');
const stockApi = require('./stockApi');
const { createAppIconBuffer } = require('./trayIcon');

let store = null;
let mainWindow = null;
let tray = null;
let isQuitting = false;
let currentHotkey = null;
let isClickThrough = false;
let boundsSaveTimer = null;
let resizeSession = null;
let drawerExpandState = null;

const MIN_W = 300;
const MAX_W = 920;
const MIN_H = 180;
const MAX_H = 1200;

// Single-instance guard
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showMainWindow();
  });
}

function getSafeBounds(saved) {
  const primary = screen.getPrimaryDisplay().workArea;
  const width = Math.min(Math.max(saved.width || 372, 260), primary.width - 20);
  const height = Math.min(Math.max(saved.height || 490, 180), primary.height - 20);

  if (typeof saved.x === 'number' && typeof saved.y === 'number') {
    const displays = screen.getAllDisplays();
    const visible = displays.some((d) => {
      const wa = d.workArea;
      const overlapX = Math.min(saved.x + width, wa.x + wa.width) - Math.max(saved.x, wa.x);
      const overlapY = Math.min(saved.y + height, wa.y + wa.height) - Math.max(saved.y, wa.y);
      return overlapX > 60 && overlapY > 40;
    });
    if (visible) {
      return { x: saved.x, y: saved.y, width, height };
    }
  }

  return {
    x: primary.x + primary.width - width - 24,
    y: primary.y + 36,
    width,
    height
  };
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.show();
  mainWindow.focus();
  if (store && store.data.settings.alwaysOnTop) {
    mainWindow.setAlwaysOnTop(true, 'floating');
  }
}

function hideMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.hide();
}

function toggleMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isVisible() && !mainWindow.isMinimized()) {
    hideMainWindow();
  } else {
    showMainWindow();
  }
}

function setClickThrough(enabled) {
  isClickThrough = Boolean(enabled);
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setIgnoreMouseEvents(isClickThrough, { forward: true });
    mainWindow.webContents.send('window:click-through-changed', isClickThrough);
  }
  updateTrayMenu();
}

function registerAppHotkey(accelerator) {
  const nextKey = String(accelerator || '').trim();
  if (!nextKey) {
    return { ok: false, error: '快捷键不能为空', hotkey: currentHotkey };
  }

  const prevKey = currentHotkey;
  if (prevKey) {
    try {
      globalShortcut.unregister(prevKey);
    } catch {
      // ignore
    }
  }

  let ok = false;
  try {
    ok = globalShortcut.register(nextKey, () => {
      toggleMainWindow();
    });
  } catch {
    ok = false;
  }

  if (ok) {
    currentHotkey = nextKey;
    updateTrayMenu();
    return { ok: true, hotkey: currentHotkey };
  }

  // Roll back to previous hotkey if available
  if (prevKey && prevKey !== nextKey) {
    try {
      if (globalShortcut.register(prevKey, () => toggleMainWindow())) {
        currentHotkey = prevKey;
      } else {
        currentHotkey = null;
      }
    } catch {
      currentHotkey = null;
    }
  } else {
    currentHotkey = null;
  }

  updateTrayMenu();
  return {
    ok: false,
    error: `快捷键 "${nextKey}" 注册失败（可能已被其他程序占用）`,
    hotkey: currentHotkey
  };
}

function scheduleSaveBounds() {
  if (!mainWindow || mainWindow.isDestroyed() || !store) return;
  if (boundsSaveTimer) clearTimeout(boundsSaveTimer);
  boundsSaveTimer = setTimeout(() => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const b = mainWindow.getBounds();
    // Persist the base (un-expanded) height if K-line drawer is temporarily expanding the window
    if (drawerExpandState) {
      store.updateBounds({
        x: b.x,
        y: b.y - drawerExpandState.deltaY,
        width: b.width,
        height: Math.max(MIN_H, b.height - drawerExpandState.deltaH)
      });
    } else {
      store.updateBounds(b);
    }
  }, 300);
}

function createMainWindow() {
  const config = store.getAll();
  const bounds = getSafeBounds(config.windowBounds);
  const icon = nativeImage.createFromBuffer(createAppIconBuffer());

  mainWindow = new BrowserWindow({
    width: bounds.width,
    height: bounds.height,
    x: bounds.x,
    y: bounds.y,
    minWidth: MIN_W,
    minHeight: MIN_H,
    maxWidth: MAX_W,
    maxHeight: MAX_H,
    icon,
    title: 'LocalStock',
    frame: false,
    transparent: true,
    thickFrame: false,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: true,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: Boolean(config.settings.alwaysOnTop),
    skipTaskbar: Boolean(config.settings.skipTaskbar),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '../preload/preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false
    }
  });

  mainWindow.setOpacity(config.settings.windowOpacity);
  if (config.settings.alwaysOnTop) {
    mainWindow.setAlwaysOnTop(true, 'floating');
  }

  mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    if (process.argv.includes('--dev')) {
      mainWindow.webContents.openDevTools({ mode: 'detach' });
    }
  });

  mainWindow.on('move', scheduleSaveBounds);
  mainWindow.on('resize', scheduleSaveBounds);

  mainWindow.on('show', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('window:visibility-changed', true);
    }
  });

  mainWindow.on('hide', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('window:visibility-changed', false);
    }
  });

  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      hideMainWindow();
    }
  });
}

function updateTrayMenu() {
  if (!tray || !store) return;
  const settings = store.data.settings;
  const hotkeyLabel = currentHotkey || settings.hotkey || '未设置';

  const menu = Menu.buildFromTemplate([
    {
      label: `显示 / 隐藏窗口 (${hotkeyLabel})`,
      click: () => toggleMainWindow()
    },
    { type: 'separator' },
    {
      label: '窗口置顶',
      type: 'checkbox',
      checked: Boolean(settings.alwaysOnTop),
      click: (item) => {
        store.updateSettings({ alwaysOnTop: item.checked });
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.setAlwaysOnTop(item.checked, 'floating');
          mainWindow.webContents.send('config:settings-updated', store.data.settings);
        }
        updateTrayMenu();
      }
    },
    {
      label: '鼠标穿透（防误触）',
      type: 'checkbox',
      checked: isClickThrough,
      click: (item) => {
        setClickThrough(item.checked);
      }
    },
    {
      label: '开机自启动',
      type: 'checkbox',
      checked: Boolean(settings.autoLaunch),
      click: (item) => {
        const enabled = item.checked;
        try {
          app.setLoginItemSettings({ openAtLogin: enabled });
          store.updateSettings({ autoLaunch: enabled });
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('config:settings-updated', store.data.settings);
          }
        } catch (err) {
          console.error('[Tray] Failed to set login item:', err.message);
        }
        updateTrayMenu();
      }
    },
    { type: 'separator' },
    {
      label: '重置窗口位置与大小',
      click: () => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        drawerExpandState = null;
        const resetBounds = getSafeBounds({ width: 456, height: 490, x: null, y: null });
        mainWindow.setBounds(resetBounds);
        store.updateBounds(resetBounds);
        showMainWindow();
      }
    },
    { type: 'separator' },
    {
      label: '退出 LocalStock',
      click: () => {
        isQuitting = true;
        app.quit();
      }
    }
  ]);

  tray.setToolTip(`LocalStock 股票悬浮窗 (${hotkeyLabel} 显隐)`);
  tray.setContextMenu(menu);
}

function createTray() {
  const icon = nativeImage.createFromBuffer(createAppIconBuffer());
  tray = new Tray(icon);
  tray.on('click', () => toggleMainWindow());
  updateTrayMenu();
}

function registerIpcHandlers() {
  ipcMain.handle('config:get', () => ({
    ...store.getAll(),
    runtime: {
      activeHotkey: currentHotkey,
      isClickThrough
    }
  }));

  ipcMain.handle('config:save', (_, partial) => {
    const saved = store.saveState(partial || {});
    return saved;
  });

  ipcMain.handle('settings:update', (_, partialSettings) => {
    const patch = partialSettings || {};
    let hotkeyResult = null;

    if (typeof patch.hotkey === 'string') {
      hotkeyResult = registerAppHotkey(patch.hotkey);
      if (!hotkeyResult.ok) {
        // Keep existing valid hotkey in config
        delete patch.hotkey;
      } else {
        patch.hotkey = hotkeyResult.hotkey;
      }
    }

    const updated = store.updateSettings(patch);
    const s = updated.settings;

    if (mainWindow && !mainWindow.isDestroyed()) {
      if (typeof patch.windowOpacity === 'number') {
        mainWindow.setOpacity(s.windowOpacity);
      }
      if (typeof patch.alwaysOnTop === 'boolean') {
        mainWindow.setAlwaysOnTop(s.alwaysOnTop, 'floating');
      }
      if (typeof patch.skipTaskbar === 'boolean') {
        mainWindow.setSkipTaskbar(s.skipTaskbar);
      }
    }

    if (typeof patch.autoLaunch === 'boolean') {
      try {
        app.setLoginItemSettings({ openAtLogin: s.autoLaunch });
      } catch {
        // ignore in unpackaged dev mode if blocked
      }
    }

    updateTrayMenu();
    return {
      settings: s,
      hotkeyResult: hotkeyResult || { ok: true, hotkey: currentHotkey }
    };
  });

  ipcMain.handle('window:hide', () => {
    hideMainWindow();
  });

  ipcMain.handle('window:quit', () => {
    isQuitting = true;
    app.quit();
  });

  ipcMain.handle('window:set-click-through', (_, enabled) => {
    setClickThrough(enabled);
    return isClickThrough;
  });

  ipcMain.handle('window:expand-for-drawer', (_, deltaHeight) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (drawerExpandState) return;
    const b = mainWindow.getBounds();
    const display = screen.getDisplayMatching(b).workArea;
    const nextHeight = Math.min(
      Math.max(b.height + Math.round(deltaHeight), MIN_H),
      Math.min(MAX_H, display.height - 24)
    );
    let nextY = b.y;
    if (nextY + nextHeight > display.y + display.height) {
      nextY = Math.max(display.y, display.y + display.height - nextHeight);
    }
    const deltaH = nextHeight - b.height;
    const deltaY = nextY - b.y;
    if (deltaH === 0 && deltaY === 0) return;

    drawerExpandState = { deltaH, deltaY };
    mainWindow.setBounds({ x: b.x, y: nextY, width: b.width, height: nextHeight });
  });

  ipcMain.handle('window:restore-from-drawer', () => {
    if (!mainWindow || mainWindow.isDestroyed() || !drawerExpandState) return;
    const { deltaH, deltaY } = drawerExpandState;
    drawerExpandState = null;
    const b = mainWindow.getBounds();
    const restoredHeight = Math.max(MIN_H, b.height - deltaH);
    const restoredY = b.y - deltaY;
    mainWindow.setBounds({ x: b.x, y: restoredY, width: b.width, height: restoredHeight });
    scheduleSaveBounds();
  });

  // DPI-safe custom resize handlers (replaces Windows thickFrame to prevent white caption bar artifact)
  ipcMain.on('window:resize-start', (_, dir) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    resizeSession = {
      dir: String(dir || ''),
      startCursor: screen.getCursorScreenPoint(),
      startBounds: mainWindow.getBounds()
    };
  });

  ipcMain.on('window:resize-move', () => {
    if (!resizeSession || !mainWindow || mainWindow.isDestroyed()) return;
    const cur = screen.getCursorScreenPoint();
    const dx = cur.x - resizeSession.startCursor.x;
    const dy = cur.y - resizeSession.startCursor.y;
    const sb = resizeSession.startBounds;
    const dir = resizeSession.dir;

    let x = sb.x;
    let y = sb.y;
    let width = sb.width;
    let height = sb.height;

    if (dir.includes('e')) {
      width = Math.min(MAX_W, Math.max(MIN_W, sb.width + dx));
    }
    if (dir.includes('s')) {
      height = Math.min(MAX_H, Math.max(MIN_H, sb.height + dy));
    }
    if (dir.includes('w')) {
      const right = sb.x + sb.width;
      width = Math.min(MAX_W, Math.max(MIN_W, sb.width - dx));
      x = right - width;
    }
    if (dir.includes('n')) {
      const bottom = sb.y + sb.height;
      height = Math.min(MAX_H, Math.max(MIN_H, sb.height - dy));
      y = bottom - height;
    }

    mainWindow.setBounds({
      x: Math.round(x),
      y: Math.round(y),
      width: Math.round(width),
      height: Math.round(height)
    });
  });

  ipcMain.on('window:resize-end', () => {
    if (resizeSession && (resizeSession.dir.includes('n') || resizeSession.dir.includes('s'))) {
      // User manually changed window height; keep their explicit height instead of auto-shrinking
      drawerExpandState = null;
    }
    resizeSession = null;
    scheduleSaveBounds();
  });

  // Stock market APIs
  ipcMain.handle('stock:quotes', async (_, symbols) => {
    return await stockApi.fetchQuotes(symbols);
  });

  ipcMain.handle('stock:search', async (_, query) => {
    return await stockApi.searchStocks(query);
  });

  ipcMain.handle('stock:intraday', async (_, symbol, fullCode) => {
    return await stockApi.fetchIntraday(symbol, fullCode);
  });

  ipcMain.handle('stock:kline', async (_, symbol, fullCode, period, count) => {
    return await stockApi.fetchKline(symbol, fullCode, period, count);
  });
}

app.whenReady().then(() => {
  store = new ConfigStore(app.getPath('userData'));
  registerIpcHandlers();
  createMainWindow();
  createTray();

  const initialHotkey = store.data.settings.hotkey || 'Alt+Q';
  const res = registerAppHotkey(initialHotkey);
  if (!res.ok) {
    console.warn('[Hotkey]', res.error);
  }

  const notifyResume = () => {
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) {
      mainWindow.webContents.send('system:resume');
    }
  };
  powerMonitor.on('resume', notifyResume);
  powerMonitor.on('unlock-screen', notifyResume);
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && isQuitting) {
    app.quit();
  }
});
