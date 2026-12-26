import { loadConfig, loadEnvFile } from './config.ts'
import { createPool, one } from './db.ts'

loadEnvFile()
const [action, address] = process.argv.slice(2)
if (!address || !['add', 'remove'].includes(action ?? '')) {
  console.log('Usage: pnpm operator add you@example.com\n       pnpm operator remove you@example.com')
  process.exit(1)
}
const db = createPool(loadConfig().databaseUrl, 1)
const user = await one<{ email: string }>(db, 'update users set is_operator = $2 where email = $1 returning email', [address.trim().toLowerCase(), action === 'add'])
console.log(user ? `${user.email} is ${action === 'add' ? 'now an operator' : 'no longer an operator'}` : `No account has the email ${address}. Sign up on the website first.`)
await db.end()
process.exit(user ? 0 : 1)
