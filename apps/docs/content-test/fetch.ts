// Reads the published docs into a file. The only step of the docs checks that
// has a token: what reads the file runs without one
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parseEnv } from 'node:util'
import { ContentClient } from '@obelism/content'
import { clientReader } from '../src/cms/reader.ts'

const at = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url))
const vars = existsSync(at('.dev.vars')) ? parseEnv(readFileSync(at('.dev.vars'), 'utf8')) : {}
const setting = (name: string) => process.env[name] || vars[name]
const token = setting('CONTENT_DELIVERY_TOKEN')
const environment = setting('CONTENT_ENVIRONMENT') === 'production' ? 'production' : 'develop'
const file = at('.content.json')

rmSync(file, { force: true })
if (!token) {
	console.log('Docs checks skipped: set CONTENT_DELIVERY_TOKEN, here or in apps/docs/.dev.vars')
} else {
	const space = /"CONTENT_SPACE_ID": "([^"]+)"/.exec(readFileSync(at('wrangler.jsonc'), 'utf8'))
	const reader = clientReader(
		new ContentClient({
			token,
			space: space![1]!,
			environment,
			// A preview token checks what is not published yet
			drafts: token.startsWith('cms_p_'),
		}),
	)
	const docs = await reader.docs()
	const home = await reader.page('home')
	writeFileSync(file, JSON.stringify({ environment, docs, home }))
}
