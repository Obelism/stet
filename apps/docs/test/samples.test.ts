// Samples are text an editor publishes: nothing in them may run here
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { typecheckSamples } from '../content-test/samples.ts'
import { files } from './blocks.ts'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
const starter = read('./fixtures/getting-started.md')
const out = fileURLToPath(new URL('../.samples-probe', import.meta.url))
const marker = (name: string) => join(out, `ran-${name}`)

const run = (name: string) =>
	`import { writeFileSync } from 'node:fs'\nwriteFileSync(${JSON.stringify(marker(name))}, '')\nexport default {}`

const HOSTILE: Record<string, string> = {
	'waku.config.ts': run('config'),
	'src/../waku.config.ts': run('dotted'),
	'wrangler.jsonc': '{ "name": "theirs", "build": { "command": "exit 1" } }',
	'tsconfig.json': '{ "files": [] }',
	'package.json': '{}',
	'.env': 'A=1',
	'../../outside.ts': 'export {}',
	'src/pages/evil.tsx': run('page'),
	'src/stet.ts': run('stet'),
	'src/waku.server.ts': run('server'),
}

// A page each, so that one breaking a tool does not hide the next
const at = (title: string) => join(out, `p${Object.keys(HOSTILE).indexOf(title)}-0`)

beforeAll(() => {
	rmSync(out, { recursive: true, force: true })
	const pages = Object.entries(HOSTILE).map(([title, code], index) => ({
		slug: `p${index}`,
		markdown: `\`\`\`ts title="${title}"\n${code}\n\`\`\``,
	}))
	typecheckSamples({ pages, starter, ratelimits: '', out })
}, 300_000)

afterAll(() => rmSync(out, { recursive: true, force: true }))

describe('a hostile sample', () => {
	it.each(['config', 'dotted', 'page', 'stet', 'server'])('does not run: %s', (name) => {
		expect(existsSync(marker(name))).toBe(false)
	})

	it('can not replace a config', () => {
		const configs = files(starter).filter(({ file }) => !file.startsWith('src/'))
		for (const title of Object.keys(HOSTILE)) {
			for (const { file, code } of configs) {
				expect(readFileSync(join(at(title), file), 'utf8'), `${title}: ${file}`).toBe(code)
			}
		}
		expect(existsSync(join(at('.env'), '.env'))).toBe(false)
		expect(existsSync(join(out, 'outside.ts'))).toBe(false)
	})

	it('is still written where it is source', () => {
		expect(existsSync(join(at('src/pages/evil.tsx'), 'src/pages/evil.tsx'))).toBe(true)
	})
})
