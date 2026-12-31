// That no edit changes more than it means to, whatever the file looks like.
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseSync } from 'vite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { unstable_readConfig } from 'wrangler'
import { cacheEntries, fillConfig, OBJECTS } from '../../stet/src/fill-config.ts'
import { versions } from '../scripts/versions.ts'
import { BINDINGS, CACHED, changeWrangler, CLASSES } from '../src/adopt-cloudflare.ts'
import { compare, diff } from '../src/adopt-print.ts'
import { literal, parseJsonc, parseModule, redact, type Parse } from '../src/adopt-source.ts'
import { find } from '../src/adopt-find.ts'
import { plan } from '../src/adopt-plan.ts'
import { changeWakuConfig } from '../src/adopt-waku-config.ts'
import { adopt } from '../src/adopt.ts'
import { installed, manifest, plain, snapshot, write, type Files } from './fixtures.ts'

const parse = parseSync as unknown as Parse
const templates = fileURLToPath(new URL('..', import.meta.url))
const DIRS = { srcDir: 'src', distDir: 'dist' }
const OBJECT = { type: 'durable-object', storage: 'sqlite' }
const EXPORTS = { RateLimiter: OBJECT, Revalidator: OBJECT }

let folder: string
beforeEach(async () => {
	folder = await mkdtemp(join(tmpdir(), 'stet-adopt-'))
})
afterEach(() => rm(folder, { recursive: true }))

const value = (code: string) => literal(parseJsonc(parse, code.replace(/^\uFEFF/, ''))!.node)

const wrangler = (code: string, file = 'wrangler.jsonc') => changeWrangler(parse, file, code, DIRS)!

const said = ({ notes }: { notes: { text: string; block?: string }[] }) =>
	notes.map(({ text, block }) => `${text}\n${block ?? ''}`).join('\n')

describe('a Wrangler config', () => {
	it.each<[string, string, object]>([
		[
			'a comment with a comma behind the last value',
			'{\n\t"name": "a",\n\t"compatibility_date": "2026-01-01" // old, keep\n}\n',
			{ name: 'a', compatibility_date: '2026-01-01', exports: EXPORTS },
		],
		[
			'a comment with a comma behind the last migration',
			'{\n\t"migrations": [\n\t\t{ "tag": "v1", "new_sqlite_classes": ["Room"] } // first, only\n\t]\n}\n',
			{
				migrations: [
					{ tag: 'v1', new_sqlite_classes: ['Room'] },
					{ tag: 'v2', new_sqlite_classes: CLASSES },
				],
			},
		],
		[
			'main last, under a line with a comment',
			'{\n\t"name": "a", // entry below, do not edit,\n\t"main": "waku/server-entry" }\n',
			{ name: 'a', exports: EXPORTS },
		],
		[
			'a comment between main and its comma',
			'{"main":"waku/server-entry" /* c */, "name":"a"}',
			{ name: 'a', exports: EXPORTS },
		],
		[
			'a comment behind main',
			'{\n\t"name": "a",\n\t"main": "./src/waku.server", // ours, }\n}\n',
			{ name: 'a', exports: EXPORTS },
		],
		['CRLF', '{\r\n\t"name": "a"\r\n}\r\n', { name: 'a', exports: EXPORTS }],
		['nothing', '{}', { exports: EXPORTS }],
		['negative numbers', '{ "limits": { "n": -1 } }', { limits: { n: -1 }, exports: EXPORTS }],
	])('is edited with %s', (_, code, expected) => {
		const result = wrangler(code)
		expect(value(result.code!)).toEqual(expected)
		if (code.includes('\r\n')) {
			expect(result.code!.replaceAll('\r\n', '')).not.toMatch(/[\r\n]/)
		}
		expect(result.code).not.toContain('ours')
	})

	it('stays strict JSON', () => {
		const { code } = wrangler('{\n  "name": "a"\n}\n', 'wrangler.json')
		expect(JSON.parse(code!)).toEqual({ name: 'a', exports: EXPORTS })
	})

	it.each([
		[
			'a deleted class, as after going back',
			'{ "exports": { "RateLimiter": { "type": "durable-object", "state": "deleted" } } }',
			'after going back from Stet',
		],
		[
			'a renamed class',
			'{ "exports": { "Revalidator": { "type": "durable-object", "state": "renamed", "renamed_to": "X" } } }',
			'after going back from Stet',
		],
		[
			'both ways of creating classes',
			'{ "exports": { "Room": { "type": "durable-object", "storage": "sqlite" } }, "env": { "a": { "migrations": [{ "tag": "v1" }] } } }',
			'both "migrations" and Durable Objects in "exports"',
		],
		['a key twice', '{ "name": "a", "name": "b" }', 'could not be edited safely'],
	])('is left alone with %s', (_, code, note) => {
		const result = wrangler(code)
		expect(result.code).toBeUndefined()
		expect(said(result)).toContain(note)
	})

	it('creates the classes the same way in every environment', async () => {
		const before = {
			name: 'a',
			compatibility_date: '2026-01-01',
			env: { staging: { migrations: [{ tag: 'v1', new_sqlite_classes: ['Foo'] }] } },
		}
		const result = wrangler(JSON.stringify(before))
		const after = value(result.code!) as typeof before & { migrations: unknown[] }
		expect(after.migrations).toEqual([{ tag: 'v1', new_sqlite_classes: CLASSES }])
		const added = result.notes.find(({ text }) => text.includes('env.staging'))!
		after.env.staging.migrations.push(value(added.block!) as never)

		const path = join(folder, 'wrangler.jsonc')
		const errorsOf = async (config: object, env: string | undefined) => {
			await writeFile(path, JSON.stringify(config))
			const read = unstable_readConfig({ config: path, env }, { hideWarnings: true })
			return fillConfig(structuredClone(read) as never, {
				isStatic: false,
				classes: new Set(['App', 'Data', 'Images', ...CLASSES]),
				images: false,
			}).errors
		}
		expect(await errorsOf(after, undefined)).toEqual([])
		expect(await errorsOf(after, 'staging')).toEqual([])
		// What would have been refused
		await expect(errorsOf({ ...before, exports: EXPORTS }, 'staging')).rejects.toThrow(
			'mutually exclusive',
		)
	})

	it('has the names and rules that Stet has', () => {
		expect(BINDINGS).toEqual(
			Object.fromEntries(OBJECTS.map(({ name, class_name }) => [name, class_name])),
		)
		expect(CLASSES).toEqual(OBJECTS.map(({ class_name }) => class_name))
		expect(CACHED).toEqual(
			Object.fromEntries(
				cacheEntries(new Set(Object.keys(CACHED)), false).map(([name, on]) => [name, on]),
			),
		)
	})

	it.each([
		{ assets: { binding: 'FILES' } },
		{ assets: { binding: 'ASSETS' } },
		{ cache: { enabled: false } },
		{ cache: { enabled: true } },
		{ exports: { default: { type: 'worker', cache: { enabled: true } } } },
		{ exports: { default: { type: 'worker', cache: { enabled: false } } } },
		{ exports: { App: { type: 'worker', cache: { enabled: false } } } },
		{ exports: { Data: { type: 'durable-object', storage: 'sqlite' } } },
		{ version_metadata: { binding: 'BUILD' } },
		{ durable_objects: { bindings: [{ name: 'REVALIDATOR', class_name: 'Room' }] } },
	])('refuses what the build refuses: %j', (config) => {
		const { errors } = fillConfig(structuredClone({ ...config, migrations: [] }) as never, {
			isStatic: false,
			classes: new Set(['App', 'Data', 'Images', ...CLASSES]),
			images: false,
		})
		const refused = errors.filter((error) => !error.includes('never creates'))
		expect(wrangler(JSON.stringify(config)).conflicts).toHaveLength(refused.length)
	})

	it('is edited right however it is laid out', () => {
		let seed = 1
		const random = (below: number) => {
			seed = (seed * 48_271) % 2_147_483_647
			return seed % below
		}
		const pick = <T>(items: T[]) => items[random(items.length)]!
		for (let run = 0; run < 400; run++) {
			let comment = 0
			/** Those that may go with `main`. */
			const near = new Set<string>()
			const eol = pick(['\n', '\r\n'])
			const gap = (nearMain = false) => {
				const text = `c${comment++}, ] } "x": ${pick(['', 'y,'])}`
				const block = `/* ${text} */`
				const found = pick(['', ' ', `${eol}\t`, block, `// ${text}${eol}\t`, `${block}${eol}\t`])
				if (nearMain && found.includes('/')) {
					near.add(found.trim())
				}
				return found
			}
			const trailing = pick([true, false])
			const join_ = (items: string[], open: string, close: string, main = -1) =>
				open +
				items
					.map((item, index) => {
						const last = index === items.length - 1
						const separator = !last || (trailing && items.length) ? ',' : ''
						const at = index === main
						// What follows the comma of `main` is on its line
						const after = index === main + 1 && main >= 0
						return `${gap(at || after)}${item}${gap(at)}${separator}${gap(at)}`
					})
					.join('') +
				// On the line of `main` when that is last
				gap(main >= 0 && main === items.length - 1) +
				close

			const expected: Record<string, unknown> = { name: 'a', vars: { K: ['v, }'] } }
			const entries = [`"name":${gap()}"a"`, `"vars":${gap()}{ "K": ["v, }"] }`]
			const migrations = pick([true, false])
			if (migrations) {
				const first = { tag: 'v1', new_sqlite_classes: ['Room'] }
				entries.push(
					`"migrations": ${join_(['{ "tag": "v1", "new_sqlite_classes": ["Room"] }'], '[', ']')}`,
				)
				expected.migrations = [first, { tag: 'v2', new_sqlite_classes: CLASSES }]
			} else {
				if (pick([true, false])) {
					const items = pick([[], ['"Other": { "type": "worker" }']])
					entries.push(`"exports": ${join_(items, '{', '}')}`)
					expected.exports = { ...(items.length && { Other: { type: 'worker' } }), ...EXPORTS }
				} else {
					expected.exports = EXPORTS
				}
			}
			const main = pick([true, false]) ? random(entries.length + 1) : -1
			if (main >= 0) {
				entries.splice(main, 0, `"main": "waku/server-entry"`)
			}
			const code = join_(entries, '{', `}${eol}`, main)

			const result = wrangler(code)
			expect(result.code, code).toBeDefined()
			expect(value(result.code!), code).toEqual(expected)
			for (const [found] of code.matchAll(/\/\*.*?\*\/|\/\/[^\r\n]*/g)) {
				if (!near.has(found.trim())) {
					expect(result.code, code).toContain(found)
				}
			}
		}
	})
})

const IMPORT = "import { cloudflare } from '@cloudflare/vite-plugin'\n"
const config = (vite: string) => `export default { vite: ${vite} }\n`

describe('a Waku config', () => {
	const change = (code: string, wrapper?: string) =>
		changeWakuConfig(parse, 'waku.config.ts', code, wrapper)

	it.each<[string, string]>([
		[
			'a namespace import',
			`import * as cf from '@cloudflare/vite-plugin'\n${config('{ plugins: [cf.cloudflare()] }')}`,
		],
		[
			'require',
			`const { cloudflare } = require('@cloudflare/vite-plugin')\n${config('{ plugins: [cloudflare()] }')}`,
		],
		[
			'a dynamic import',
			`const cf = await import('@cloudflare/vite-plugin')\n${config('{ plugins: [cf.cloudflare()] }')}`,
		],
		['a wrapper', `${IMPORT}const cf = () => cloudflare()\n${config('{ plugins: [cf()] }')}`],
		[
			'two names for it',
			`${IMPORT}import { cloudflare as other } from '@cloudflare/vite-plugin'\n${config('{ plugins: [cloudflare(), other()] }')}`,
		],
		['an assertion on vite', `${IMPORT}${config('{ plugins: [cloudflare()] } as const')}`],
		['an assertion on the list', `${IMPORT}${config('{ plugins: [cloudflare()] as const }')}`],
		['a hole', config('{ plugins: [a(), , b()] }')],
	])('is left alone with %s', (_, code) => {
		expect(change(code).kind).toBe('manual')
	})

	it('is left alone when a file of its own uses the plugin', async () => {
		await write(folder, {
			...plain(),
			'waku.config.ts':
				"import { plugins } from './build/plugins'\nexport default { vite: { plugins } }\n",
			'build/plugins.ts': `export { cf as plugins } from './cf.ts'\n`,
			'build/cf.ts': `${IMPORT}export const cf = [cloudflare()]\n`,
			...installed(),
		})
		const output = await adopt(folder, { versions: versions(), templates })
		expect(output).toContain('build/cf.ts uses @cloudflare/vite-plugin')
		expect(output).not.toContain('Change waku.config.ts\n')
	})

	it.each<[string, string, string]>([
		[
			'a comment behind the removed item',
			'{\n\t\tplugins: [\n\t\t\tcloudflare(), // dev, ]\n\t\t\ta(),\n\t\t],\n\t}',
			'a()',
		],
		['a comment before its comma', '{ plugins: [cloudflare() /* c */, a()] }', 'a()'],
		['the plugin last', '{ plugins: [a(), cloudflare()] }', 'a()'],
		['CRLF', '{\n\t\tplugins: [\n\t\t\tcloudflare(),\n\t\t\ta(),\n\t\t],\n\t}', 'a()'],
		['a BOM', '{ plugins: [cloudflare(), a()] }', 'a()'],
		[
			'a template over lines',
			'{\n\t\tplugins: [\n\t\t\ta(`x\n\t\ty`),\n\t\t\tcloudflare(),\n\t\t],\n\t}',
			'a(`x\n\t\ty`)',
		],
	])('is edited with %s, or left alone', (name, vite, kept) => {
		const written = `${name === 'a BOM' ? '\uFEFF' : ''}${IMPORT}${config(vite)}`
		const code = name === 'CRLF' ? written.replaceAll('\n', '\r\n') : written
		const result = change(code)
		if (result.kind !== 'edit') {
			expect(name).toBe('a template over lines')
			return
		}
		if (name === 'CRLF') {
			expect(result.code.replaceAll('\r\n', '')).not.toMatch(/[\r\n]/)
		}
		const body = parseModule(parse, 'x.ts', result.code.replace(/^\uFEFF/, ''))!.body
		const call = body.at(-1)!.declaration.properties[0].value
		const list = call.arguments[0].properties[0].value.elements
		const text = result.code.replace(/^\uFEFF/, '')
		expect(
			list.map((node: { start: number; end: number }) => text.slice(node.start, node.end)),
		).toEqual([kept])
		expect(result.code).not.toMatch(/\[\s*,|,\s*,/)
		expect(result.code.startsWith('\uFEFF')).toBe(name === 'a BOM')
	})

	it('keeps a comment about the last import on its line', () => {
		const result = change("import a from 'a' // why\nexport default { vite: { plugins: [a()] } }\n")
		expect(result.kind === 'edit' && result.code).toContain("from 'a' // why\n")
	})
})

/** Runs adopt on an app, and checks that nothing in it changed. */
async function run(files: Files, prepare?: () => Promise<unknown>) {
	await write(folder, files)
	await prepare?.()
	const root = join(folder, 'app')
	const before = await snapshot(folder)
	const output = await adopt(root, { versions: versions(), templates })
	expect(await snapshot(folder)).toEqual(before)
	return output
}

const inApp = (files: Files) =>
	Object.fromEntries(Object.entries(files).map(([path, code]) => [`app/${path}`, code]))

describe('what is printed', () => {
	it('has no secrets of the app', async () => {
		const output = await run(
			inApp({
				...plain(),
				'package.json': manifest({
					scripts: { x: 'CLOUDFLARE_API_TOKEN=sk_live_1 wrangler whoami' },
					dependencies: { waku: 'git+https://user:sk_live_2@example.com/waku.git' },
				}),
				'waku.config.ts': `process.env.API_TOKEN ??= 'sk_live_3' // sk_live_4
export default { vite: { define: { A: \`sk_live_5\` }, plugins: [a()] } }
`,
				'wrangler.jsonc': `{
	"vars": { "K": ["sk_live_6"], "N": 90210 }, // sk_live_7
}
`,
				...installed(),
			}),
		)
		expect(output).not.toMatch(/sk_live|90210/)
		expect(output).toContain('+\t"exports": {')
	})

	it('has no secrets in a snippet', async () => {
		const output = await run(
			inApp({
				...plain(),
				'waku.config.ts':
					"export default { vite: { environments: {}, plugins: [a({ authToken: 'sk_live' })] } }\n",
				...installed(),
			}),
		)
		expect(output).toContain("a({ authToken: '…' })")
		expect(output).not.toContain('sk_live')
	})

	it("shows nothing of a file it can't read", () => {
		expect(redact(parse, 'wrangler.jsonc', '{ "a": ')).toBeUndefined()
	})

	it('has nothing a terminal would act on', async () => {
		const bad = '\u001b[2J\nFAKE: line'
		const output = await run(
			inApp({
				...plain(),
				'package.json': manifest({ scripts: { [bad]: 'waku build && x' } }),
				'wrangler.jsonc': JSON.stringify({ hyperdrive: [{ binding: bad }] }),
				...installed({ waku: `1.0.0${bad}` }),
			}),
		)
		expect(output).not.toContain('\u001b')
		expect(output).not.toMatch(/^FAKE/m)
	})

	it('has a diff of a long file that takes little memory', () => {
		const before = `${Array.from({ length: 30_000 }, (_, index) => `line ${index}`).join('\n')}\n`
		const output = diff(
			{
				type: 'file',
				title: '',
				details: [],
				path: '.gitignore',
				before,
				after: `${before}.cloudflare\n`,
			},
			parse,
		)
		expect(output).toEqual(['@@ -29999,2 +29999,3 @@', ' …', ' …', '+.cloudflare'])
		expect(
			compare(['a', 'b', 'c'], ['x', 'b'])
				.map(({ sign }) => sign)
				.join(''),
		).toBe('-+ -')
	})
})

describe('a byte order mark and CRLF', () => {
	it.each([
		[1, 'wrangler.jsonc', '{\n\t"name": "a"\n}\n'],
		[2, '.gitignore', 'dist\n'],
	] as const)('are kept with version %i', async (cloudflare, path, code) => {
		const files = plain()
		const crlf = (code: string) => `\uFEFF${code.replaceAll('\n', '\r\n')}`
		await write(folder, {
			...files,
			'package.json': crlf(files['package.json']!),
			[path]: crlf(code),
			...installed(),
		})
		const { steps } = plan(await find(folder), {
			cloudflare,
			versions: versions(),
			templates: { 1: '', 2: '' },
		})
		const changed = steps.flatMap((step) =>
			step.type === 'file' && step.before !== undefined ? [step] : [],
		)
		expect(changed.map(({ path }) => path)).toEqual(expect.arrayContaining([path]))
		for (const { before, after } of changed) {
			expect(before).toMatch(/^\uFEFF/)
			expect(after).toMatch(/^\uFEFF[^\uFEFF]*$/)
			expect(after.replaceAll('\r\n', '')).not.toMatch(/[\r\n]/)
		}
	})
})

describe('a symbolic link', () => {
	it('is not read or planned as a .gitignore', async () => {
		const output = await run(
			{
				...inApp({ ...plain(), 'cloudflare.config.ts': 'export default {}\n', ...installed() }),
				'outside.txt': 'TOP SECRET\n',
			},
			() => symlink('../outside.txt', join(folder, 'app/.gitignore')),
		)
		expect(output).not.toContain('TOP SECRET')
		expect(output).toContain('.gitignore is a symbolic link')
		expect(output).not.toMatch(/\d\. \w+ \.gitignore/)
	})

	it('is not written through as src/stet.ts', async () => {
		const output = await run(inApp({ ...plain(), ...installed() }), () =>
			symlink('../../outside.ts', join(folder, 'app/src/stet.ts')),
		)
		expect(output).toContain('src/stet.ts is a symbolic link')
		expect(output).not.toContain('Create src/stet.ts')
	})
})

describe("the app's Vite", () => {
	it('is not taken from a folder above the app', async () => {
		const { 'node_modules/vite/package.json': pkg, ...rest } = installed()
		const files = {
			...inApp({ ...plain(), ...rest }),
			// Above the app, and no workspace
			'node_modules/vite/package.json': pkg!,
			'node_modules/vite/index.js': "throw new Error('ran')\n",
		}
		delete (files as Files)['app/node_modules/vite/index.js']
		await expect(run(files)).rejects.toThrow('not installed')
	})
})
