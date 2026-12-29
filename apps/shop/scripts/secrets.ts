// Writes the secrets the Worker may have, and only those, from .env.local:
//   node scripts/secrets.ts <file>
import { randomBytes } from 'node:crypto'
import { appendFileSync, existsSync, writeFileSync } from 'node:fs'

// An allowlist: the file also holds admin and management tokens
const ALLOWED = [
	'NEXT_PUBLIC_SHOPIFY_STORE_DOMAIN',
	'NEXT_PUBLIC_SHOPIFY_STOREFRONT_ACCESS_TOKEN',
	'CONTENT_DELIVERY_TOKEN',
	'CONTENT_SPACE_ID',
	'CONTENT_ENVIRONMENT',
]

const local = new URL('../e2e/.env', import.meta.url)
process.loadEnvFile(new URL('../.env.local', import.meta.url))
if (existsSync(local)) {
	process.loadEnvFile(local)
}
if (!process.env.SHOPIFY_WEBHOOK_SECRET) {
	process.env.SHOPIFY_WEBHOOK_SECRET = randomBytes(32).toString('hex')
	appendFileSync(local, `SHOPIFY_WEBHOOK_SECRET=${process.env.SHOPIFY_WEBHOOK_SECRET}\n`, {
		mode: 0o600,
	})
}

const [target] = process.argv.slice(2)
if (!target) {
	throw new Error('Usage: node scripts/secrets.ts <file>')
}
const lines = [...ALLOWED, 'SHOPIFY_WEBHOOK_SECRET'].map((name) => {
	const value = process.env[name]
	if (!value) {
		throw new Error(`${name} is missing`)
	}
	return `${name}=${value}`
})
writeFileSync(target, `${lines.join('\n')}\n`, { mode: 0o600 })
console.log(`Wrote ${lines.length} secrets`)
