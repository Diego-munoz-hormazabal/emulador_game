import { BrowserWindow, Event } from 'electron'
import { logger } from './logger'

// Dofus Touch now logs in through Ankama's web auth (OAuth). The mobile client
// opens auth.ankama.com in a browser tab and receives the result through the
// `dofustouch://authorized?code=...` deep link. We open that page in our own
// window and hand the deep link back to the game instead of the OS.
const AUTH_ORIGIN = 'https://auth.ankama.com/'
const DEEP_LINK = 'dofustouch://authorized'

export const openWebAuthWindow = (url: string, parent?: BrowserWindow): Promise<string> => {
  if (!url.startsWith(AUTH_ORIGIN)) {
    return Promise.reject(new Error('Refusing to open web auth for ' + url))
  }

  return new Promise((resolve) => {
    let settled = false
    const win = new BrowserWindow({
      parent,
      modal: !!parent,
      width: 520,
      height: 760,
      autoHideMenuBar: true,
      title: 'Ankama',
      webPreferences: {
        // separate, persistent session: keeps the Ankama login between launches
        partition: 'persist:ankama-web-auth',
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false
      }
    })

    const finish = (result: string) => {
      if (settled) return
      settled = true
      resolve(result)
      if (!win.isDestroyed()) win.close()
    }

    const onNavigate = (event: Event, target: string) => {
      if (target.startsWith(DEEP_LINK)) {
        event.preventDefault()
        logger.info('WebAuth -> received deep link')
        finish(target)
      }
    }

    win.webContents.on('will-redirect', onNavigate)
    win.webContents.on('will-navigate', onNavigate)
    win.webContents.setWindowOpenHandler(({ url: target }) => {
      if (target.startsWith(DEEP_LINK)) {
        finish(target)
        return { action: 'deny' }
      }
      // social logins (Google, Apple, Steam...) open their own popup
      return target.startsWith('https:') ? { action: 'allow' } : { action: 'deny' }
    })
    win.on('closed', () => finish(DEEP_LINK + '?error=closed'))

    win.loadURL(url).catch((e) => {
      // aborted loads are expected when we cancel the deep link navigation
      if (!settled) logger.warn('WebAuth -> load failed', e)
    })
  })
}
