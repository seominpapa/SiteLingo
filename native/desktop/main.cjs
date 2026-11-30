const { app, BrowserWindow, session } = require('electron')
const { homepage } = require('./package.json')

const root = new URL(homepage)
if (root.protocol !== 'https:') throw new Error('SiteLingo requires an HTTPS server.')
const matches = (url) => {
  try { return new URL(url).origin === root.origin } catch { return false }
}

app.setName('SiteLingo')

function createWindow() {
  const window = new BrowserWindow({
    width: 1160, height: 840, minWidth: 360, minHeight: 550, title: 'SiteLingo',
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true },
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event, url) => {
    if (!matches(url)) event.preventDefault()
  })
  window.webContents.on('will-redirect', (event, url) => {
    if (!matches(url)) event.preventDefault()
  })
  window.loadURL(root.href).catch((error) => {
    console.error('Could not open SiteLingo:', error.code ?? error.name)
  })
}

app.whenReady().then(() => {
  const permissions = session.defaultSession
  permissions.setPermissionRequestHandler((contents, permission, allow, details) => {
    const goodOrigin = contents && matches(contents.getURL()) && matches(details.requestingUrl ?? contents.getURL())
    const audioOnly = details.mediaTypes?.length > 0 && details.mediaTypes.every((kind) => kind === 'audio')
    allow(Boolean(goodOrigin && (permission === 'clipboard-sanitized-write' || (permission === 'media' && audioOnly))))
  })
  permissions.setPermissionCheckHandler((contents, permission, origin, details) => {
    if (!contents || !matches(contents.getURL()) || !matches(origin)) return false
    return permission === 'clipboard-sanitized-write' || (permission === 'media' && details.mediaType === 'audio')
  })
  createWindow()
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow() })
})

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
