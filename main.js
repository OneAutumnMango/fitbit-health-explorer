const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const health = require('./health-client');
const insights = require('./insights');

let mainWindow;

// Title bar overlay colors per theme (Windows custom title bar).
const TITLEBAR = {
  dark: { color: '#0b0e17', symbolColor: '#e6e8ee', height: 56 },
  light: { color: '#eaf0fb', symbolColor: '#283042', height: 56 },
};

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1240,
    height: 860,
    minWidth: 940,
    minHeight: 640,
    backgroundColor: '#0b0e17',
    titleBarStyle: 'hidden',
    titleBarOverlay: TITLEBAR.dark,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
    title: 'Fitbit Health Explorer',
  });
  mainWindow.loadFile('index.html');
  if (process.env.DEVTOOLS === '1') mainWindow.webContents.openDevTools({ mode: 'detach' });

  // Forward renderer console + crashes to the main terminal for debugging.
  mainWindow.webContents.on('console-message', (_e, level, message, line, src) => {
    console.log(`[renderer] ${message}`);
  });
  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    console.error('[renderer crashed]', details);
  });
}

app.whenReady().then(createWindow);
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });

// --- IPC ---

ipcMain.handle('is-logged-in', () => health.isLoggedIn());

ipcMain.handle('set-theme', (_e, theme) => {
  const overlay = TITLEBAR[theme] || TITLEBAR.dark;
  if (process.platform === 'win32' && mainWindow && mainWindow.setTitleBarOverlay) {
    try { mainWindow.setTitleBarOverlay(overlay); } catch { /* unsupported */ }
  }
  return { ok: true };
});

ipcMain.handle('login', async () => {
  try {
    const info = await health.login();
    return { success: true, ...info };
  } catch (e) {
    return { success: false, message: e.message };
  }
});

ipcMain.handle('logout', async () => {
  health.logout();
  return { success: true };
});

ipcMain.handle('get-dashboard', async (_e, opts) => {
  try {
    const data = await health.getDashboard(opts || {});
    return { success: true, data };
  } catch (e) {
    return { success: false, message: e.message };
  }
});

ipcMain.handle('get-insights', async (_e, opts) => {
  try {
    const data = await insights.refreshAndGetInsights(opts || {});
    return { success: true, data };
  } catch (e) {
    return { success: false, message: e.message };
  }
});

ipcMain.handle('get-cached-insights', (_e, opts) => {
  try {
    return { success: true, data: insights.getCachedInsights(opts || {}) };
  } catch (e) {
    return { success: false, message: e.message };
  }
});

ipcMain.handle('get-trends', (_e, opts) => {
  try {
    return { success: true, data: insights.getTrends(opts || {}) };
  } catch (e) {
    return { success: false, message: e.message };
  }
});
