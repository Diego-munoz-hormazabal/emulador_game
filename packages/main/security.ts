import { app, session, shell } from 'electron'
import { logger } from './logger'

// Permissions the app actually uses: desktop notifications (sale / fight mods),
// fullscreen and writing to the clipboard. Everything else (camera, microphone,
// geolocation, MIDI, USB, HID, serial...) is refused.
const ALLOWED_PERMISSIONS = new Set(['notifications', 'fullscreen', 'clipboard-sanitized-write'])

// Pages of the app itself: the local game server, the Vite dev server and
// bundled files. Ankama's web auth runs in its own window and session.
const isAppUrl = (url: string): boolean => /^(https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/|file:\/\/)/.test(url)

const WEB_AUTH_PARTITION = 'persist:ankama-web-auth'

export const setupSecurity = () => {
  app.on('session-created', (ses) => {
    ses.setPermissionRequestHandler((webContents, permission, callback) => {
      const allowed = ALLOWED_PERMISSIONS.has(permission)
      if (!allowed) logger.warn(`Security -> denied permission "${permission}"`)
      callback(allowed)
    })
    ses.setPermissionCheckHandler((webContents, permission) => ALLOWED_PERMISSIONS.has(permission))
  })

  app.on('web-contents-created', (event, contents) => {
    // <webview> is not used by the app: never let a page attach one
    contents.on('will-attach-webview', (e) => {
      logger.warn('Security -> blocked <webview>')
      e.preventDefault()
    })

    // app windows must not navigate away to remote sites; open them in the
    // system browser instead (the web auth window is allowed to navigate)
    contents.on('will-navigate', (e, url) => {
      if (contents.session === session.fromPartition(WEB_AUTH_PARTITION)) return
      if (isAppUrl(url)) return
      e.preventDefault()
      logger.warn('Security -> blocked navigation to ' + url)
      if (url.startsWith('https:')) shell.openExternal(url)
    })
  })
}
