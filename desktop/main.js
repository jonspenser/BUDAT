const { app, BrowserWindow, shell } = require('electron');
const path = require('path');
const { start } = require('./server');

let server;
async function createWindow() {
  server = await start(path.join(__dirname, 'web'));
  const win = new BrowserWindow({
    width: 480, height: 900, minWidth: 360, minHeight: 600,
    backgroundColor: '#050000', title: 'BUDAT',
    titleBarStyle: 'hiddenInset',
    webPreferences: { contextIsolation: true },
  });
  win.loadURL(`http://127.0.0.1:${server.address().port}/`);
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
}
app.whenReady().then(createWindow);
app.on('window-all-closed', () => { server && server.close(); app.quit(); });
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
