import { createServer } from 'node:http'
import { createApp, type Deps } from './app.ts'
import { cleanUp } from './jobs.ts'
import { migrate } from './migrate.ts'

const HOUR = 3600_000

export async function serve(deps: Deps) {
  const { db, config } = deps
  const applied = await migrate(db)
  if (applied.length) console.log(`Database updated: ${applied.join(', ')}`)
  const { app, sender } = createApp(deps)
  const server = createServer(app)
  server.keepAliveTimeout = 75_000
  server.headersTimeout = 80_000
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(config.port, config.host, () => {
      server.off('error', reject)
      resolve()
    })
  })
  const runCleanUp = () => cleanUp(db).catch((error) => console.error('Clean-up failed:', (error as Error).message))
  const timer = setInterval(runCleanUp, 12 * HOUR)
  await runCleanUp()
  sender.kick()

  const stop = async (graceMs = 5000) => {
    clearInterval(timer)
    const closed = new Promise<void>((resolve) => server.close(() => resolve()))
    server.closeIdleConnections()
    let deadline: NodeJS.Timeout | undefined
    await Promise.race([Promise.all([closed, sender.stop()]), new Promise<void>((resolve) => (deadline = setTimeout(resolve, graceMs)))])
    clearTimeout(deadline)
    server.closeAllConnections()
    await db.end()
  }
  return { server, sender, stop }
}

export function stopOnSignal(stop: () => Promise<void>) {
  let stopping = false
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      if (stopping) process.exit(1)
      stopping = true
      stop().then(() => process.exit(0), () => process.exit(1))
    })
  }
}
