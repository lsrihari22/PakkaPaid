import { existsSync } from 'node:fs'
import path from 'node:path'
import { loadConfig, loadEnvFile } from './config.ts'
import { createPool } from './db.ts'
import { smtpMailer } from './mail.ts'
import { ensureDatabase } from './migrate.ts'
import { serve, stopOnSignal } from './serve.ts'

loadEnvFile()
const config = loadConfig()
if (!process.env.DATABASE_URL) await ensureDatabase(config.databaseUrl)
const webDir = path.resolve(import.meta.dirname, '../dist')
const built = existsSync(path.join(webDir, 'index.html'))
const { stop } = await serve({ db: createPool(config.databaseUrl), config, mailer: smtpMailer(config), webDir: built ? webDir : undefined })
console.log(`PakkaPaid is running on ${config.baseUrl}${built ? '' : ' (API only, the website is not built)'}`)
stopOnSignal(stop)
