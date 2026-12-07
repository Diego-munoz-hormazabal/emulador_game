import express from 'express'
import cors from 'cors'
import getPort from 'get-port'
import { Server } from 'http'

export interface LocalServerOptions {
  host: string
  preferredPort: number
  routes: Record<string, string> // url prefix -> file or folder on disk
  extraOrigins?: string[] // e.g. the Vite dev server in development
}

/**
 * Serves the game files to the app's own windows.
 * Only this computer may reach it: it listens on loopback, answers only to
 * local Host headers (blocks DNS rebinding) and only allows the app's own
 * origins through CORS.
 */
export const createLocalServer = async ({
  host,
  preferredPort,
  routes,
  extraOrigins = []
}: LocalServerOptions): Promise<{ server: Server; port: number }> => {
  const port = await getPort({ port: preferredPort, host })
  const allowedHosts = [`localhost:${port}`, `${host}:${port}`]
  const allowedOrigins = ['null', 'file://', ...allowedHosts.map((h) => 'http://' + h), ...extraOrigins]

  const app = express()
  app.disable('x-powered-by')
  app.use((req, res, next) => {
    if (!allowedHosts.includes(req.headers.host ?? '')) {
      res.status(403).end()
      return
    }
    next()
  })
  app.use(cors({ origin: (origin, callback) => callback(null, !origin || allowedOrigins.includes(origin)) }))
  for (const [prefix, path] of Object.entries(routes)) {
    app.use(prefix, express.static(path))
  }

  const server = await new Promise<Server>((resolve, reject) => {
    const s = app.listen(port, host, () => resolve(s))
    s.on('error', reject)
  })
  return { server, port }
}
