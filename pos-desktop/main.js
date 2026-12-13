'use strict';
/*
 * Aplicación «Caja» (D84): el punto de venta como programa de Windows.
 *
 * - La pantalla es la misma del POS (frontend/pos-app), servida desde esta computadora.
 * - La primera vez pide la dirección del servidor de la oficina y la guarda.
 * - Ctrl+Shift+S vuelve a abrir esa configuración. F11 cambia pantalla completa.
 */
const { app, BrowserWindow, Menu, ipcMain, dialog } = require('electron');
const fs = require('fs');
const path = require('path');
const { createLocalServer, probeServer } = require('./server');

const LOCAL_PORT = 47800; // fijo: los datos del modo sin conexión quedan ligados a esta dirección
const ORIGIN = `http://127.0.0.1:${LOCAL_PORT}`;
const DEFAULT_SERVER_PORT = 3002;

if (!app.requestSingleInstanceLock()) app.quit();

const configFile = () => path.join(app.getPath('userData'), 'config.json');
function readConfig() {
  try {
    const data = JSON.parse(fs.readFileSync(configFile(), 'utf8'));
    if (typeof data.host === 'string' && data.host) return { host: data.host, port: Number(data.port) || DEFAULT_SERVER_PORT, fullscreen: Boolean(data.fullscreen) };
  } catch { /* sin configurar */ }
  return null;
}
function writeConfig(config) {
  fs.mkdirSync(path.dirname(configFile()), { recursive: true });
  fs.writeFileSync(configFile(), JSON.stringify(config, null, 2));
}

/** «192.168.1.10», «192.168.1.10:3002» o «http://servidor:3002» → { host, port }. */
function parseAddress(raw) {
  const text = String(raw || '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
  const match = /^([a-z0-9.-]+|\[[0-9a-f:]+\])(?::(\d{1,5}))?$/i.exec(text);
  if (!match) return null;
  const port = match[2] ? Number(match[2]) : DEFAULT_SERVER_PORT;
  if (port < 1 || port > 65535) return null;
  return { host: match[1].replace(/^\[|\]$/g, ''), port };
}

let config = null;
let mainWindow = null;
const webRoot = app.isPackaged ? path.join(process.resourcesPath, 'web') : path.join(__dirname, '..', 'frontend', 'pos-app', 'out');

const secureWeb = {
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  spellcheck: false,
};

function openSetup() {
  mainWindow.loadFile(path.join(__dirname, 'setup.html'));
}
function openRegister() {
  mainWindow.loadURL(`${ORIGIN}/`);
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1366,
    height: 800,
    minWidth: 1024,
    minHeight: 640,
    show: false,
    title: 'Caja',
    backgroundColor: '#eef0f3',
    autoHideMenuBar: true,
    webPreferences: { ...secureWeb, preload: path.join(__dirname, 'preload.js') },
  });
  mainWindow.once('ready-to-show', () => {
    mainWindow.maximize();
    if (config?.fullscreen) mainWindow.setFullScreen(true);
    mainWindow.show();
  });

  const wc = mainWindow.webContents;
  // La ventana solo muestra la caja y la pantalla de configuración; nada de internet.
  wc.on('will-navigate', (event, url) => {
    if (!url.startsWith(`${ORIGIN}/`) && !url.startsWith('file:')) event.preventDefault();
  });
  // Pantalla para el cliente (segundo monitor) y documentos: solo de la propia caja.
  wc.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(`${ORIGIN}/`) || url.startsWith('blob:')) {
      return { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true, webPreferences: { ...secureWeb } } };
    }
    return { action: 'deny' };
  });
  wc.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    if (input.control && input.shift && input.key.toLowerCase() === 's') {
      event.preventDefault();
      openSetup();
    } else if (input.key === 'F11') {
      event.preventDefault();
      const next = !mainWindow.isFullScreen();
      mainWindow.setFullScreen(next);
      if (config) writeConfig({ ...config, fullscreen: next });
      config = config && { ...config, fullscreen: next };
    }
  });
  // Sin permisos especiales salvo la cámara (lector de códigos por cámara, si se usa).
  wc.session.setPermissionRequestHandler((_wc, permission, callback) => callback(permission === 'media' || permission === 'clipboard-sanitized-write'));

  if (config) openRegister();
  else openSetup();
}

ipcMain.handle('caja:get-config', () => (config ? `${config.host}${config.port === DEFAULT_SERVER_PORT ? '' : `:${config.port}`}` : ''));
ipcMain.handle('caja:test', async (_event, raw) => {
  const address = parseAddress(raw);
  if (!address) return { ok: false, message: 'Escribe la dirección del servidor, por ejemplo 192.168.1.10' };
  return probeServer(address.host, address.port);
});
ipcMain.handle('caja:save', async (_event, raw) => {
  const address = parseAddress(raw);
  if (!address) return { ok: false, message: 'Escribe la dirección del servidor, por ejemplo 192.168.1.10' };
  const probe = await probeServer(address.host, address.port);
  if (!probe.ok) return probe;
  config = { ...address, fullscreen: config?.fullscreen ?? false };
  writeConfig(config);
  openRegister();
  return { ok: true };
});
ipcMain.handle('caja:cancel', () => {
  if (config) openRegister();
});

app.on('second-instance', () => {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
});

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  config = readConfig();
  const server = createLocalServer({ webRoot, port: LOCAL_PORT, target: () => config });
  server.on('error', (error) => {
    dialog.showErrorBox('Caja', `No se pudo iniciar la caja (puerto ${LOCAL_PORT}): ${error.message}\n\nCierra otras ventanas de la caja y vuelve a abrirla.`);
    app.quit();
  });
  server.listen(LOCAL_PORT, '127.0.0.1', createWindow);
});

app.on('window-all-closed', () => app.quit());
app.on('web-contents-created', (_event, contents) => {
  contents.on('will-attach-webview', (event) => event.preventDefault());
});
