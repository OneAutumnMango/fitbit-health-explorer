const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('healthAPI', {
  isLoggedIn: () => ipcRenderer.invoke('is-logged-in'),
  setTheme: (theme) => ipcRenderer.invoke('set-theme', theme),
  login: () => ipcRenderer.invoke('login'),
  logout: () => ipcRenderer.invoke('logout'),
  getDashboard: (opts) => ipcRenderer.invoke('get-dashboard', opts),
  getInsights: (opts) => ipcRenderer.invoke('get-insights', opts),
  getCachedInsights: (opts) => ipcRenderer.invoke('get-cached-insights', opts),
  getTrends: (opts) => ipcRenderer.invoke('get-trends', opts),
});
