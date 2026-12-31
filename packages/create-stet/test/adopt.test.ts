import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseSync } from 'vite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { fillConfig } from '../../stet/src/fill-config.ts'
import { stet } from '../../stet/src/vite.ts'
import { versions } from '../scripts/versions.ts'
import { adopt } from '../src/adopt.ts'
import { find } from '../src/adopt-find.ts'
import { plan, satisfies, workerName, type Plan } from '../src/adopt-plan.ts'
import { literal, parseJsonc, type Parse } from '../src/adopt-source.ts'
import { destination, parseArguments, type CloudflarePlugin } from '../src/scaffold.ts'
import {
	installed,
	manifest,
	onCloudflare,
	PAGES,
	plain,
	snapshot,
	write,
	type Files,
} from './fixtures.ts'

const templates = fileURLToPath(new URL('..', import.meta.url))

let folder: string
beforeEach(async () => {
	folder = await mkdtemp(join(tmpdir(), 'stet-adopt-'))
})
afterEach(() => rm(folder, { recursive: true }))

/** Plans an app, and checks that nothing in it changed. */
async function run(
	files: Files,
	{ cloudflare, app = '.' }: { cloudflare?: CloudflarePlugin; app?: string } = {},
) {
	await write(folder, files)
	const root = join(folder, app)
	const before = await snapshot(folder)
	try {
		const output = await adopt(root, { cloudflare, versions: versions(), templates })
		const found = await find(root)
		let result: Plan | undefined
		if (!output.includes('already uses Stet')) {
			result = plan(found, {
				cloudflare,
				versions: versions(),
				templates: { 1: '{ "name": "{{name}}" }\n', 2: "name: '{{name}}'\n" },
			})
		}
		const file = (path: string) => {
			const step = result!.steps.find((step) => step.type === 'file' && step.path === path)
			return step?.type === 'file' ? step.after : undefined
		}
		return {
			output,
			file,
			notes: result?.notes.join('\n') ?? '',
			warnings: result?.warnings.join('\n') ?? '',
			commands: result?.steps.flatMap((step) => (step.type === 'run' ? step.commands : [])) ?? [],
		}
	} finally {
		expect(await snapshot(folder)).toEqual(before)
	}
}

const config = (code: string) => literal(parseJsonc(parseSync as unknown as Parse, code))

/** What the build would say of a planned Wrangler config. */
const errorsOf = (code: string) =>
	fillConfig(config(code) as never, {
		isStatic: false,
		classes: new Set(['App', 'Data', 'Images', 'RateLimiter', 'Revalidator']),
		images: false,
	}).errors

describe('the command', () => {
	it('is the first argument, and no name for an app', () => {
		expect(parseArguments(['adopt', '--dry-run'])).toMatchObject({ adopt: true, name: undefined })
		expect(parseArguments(['--cloudflare', '2', 'adopt'])).toMatchObject({ cloudflare: 2 })
		expect(() => parseArguments(['adopt', '--static'])).toThrow('--static is for a new app')
		expect(() => parseArguments(['my-app', '--dry-run'])).toThrow('--dry-run is for adopt')
		expect(() => parseArguments(['adopt', 'my-app'])).toThrow('Unexpected "my-app"')
		expect(() => destination('adopt', folder)).toThrow('no app can be called that')
	})

	it('can rely on stet() returning nothing that a spread next to it replaces', () => {
		expect(Object.keys(stet())).toEqual(['environments', 'plugins'])
	})

	it('compares versions with the ranges it is given', () => {
		expect(satisfies('19.3.4', '~19.3.1')).toBe(true)
		expect(satisfies('19.4.0', '~19.3.1')).toBe(false)
		expect(satisfies('1.80.0', '^1.72.4')).toBe(true)
		expect(satisfies('2.2.3', '^1.72.4')).toBe(false)
		expect(satisfies('1.0.0-rc.7', '1.0.0-rc.8')).toBe(false)
	})

	it('makes a Worker name', () => {
		expect(workerName({ name: '@acme/My_App.web' }, 'x')).toBe('my-app-web')
		expect(workerName({}, '__')).toBe('my-app')
	})
})

describe('an app without Cloudflare', () => {
	it('gets everything, with version 1', async () => {
		const { file, commands, notes, output } = await run({ ...plain(), ...installed() })
		const { dependencies, devDependencies } = versions()[1]
		expect(commands).toEqual([
			['npm', 'i', `@obelism/stet@${dependencies['@obelism/stet']}`],
			[
				'npm',
				'i',
				'-D',
				`@cloudflare/vite-plugin@${devDependencies['@cloudflare/vite-plugin']}`,
				'vite@^8.0.0',
				`wrangler@${devDependencies.wrangler}`,
			],
		])
		expect(file('waku.config.ts')).toContain('defineConfig({ vite: stet() })')
		expect(file('wrangler.jsonc')).toContain('"name": "my-app"')
		expect(file('src/stet.ts')).toContain('bypass: () => true')
		expect(file('.gitignore')).toBeUndefined()
		expect(file('package.json')).toContain('"deploy": "waku build && wrangler deploy"')
		expect(notes).toContain('static already: index.tsx')
		expect(notes).toContain('candidates for `pageCache`): news.tsx')
		expect(notes).toContain('cookies, headers or search params: account.tsx')
		expect(output).toContain('Nothing was changed.')
	})

	it('can be set up for version 2', async () => {
		const { file, commands } = await run(
			{ ...plain(), '.gitignore': 'dist', ...installed() },
			{ cloudflare: 2 },
		)
		expect(file('cloudflare.config.ts')).toContain("name: 'my-app'")
		expect(file('wrangler.jsonc')).toBeUndefined()
		expect(file('.gitignore')).toBe('dist\n.cloudflare\n')
		expect(file('package.json')).toContain('cf deploy --prebuilt')
		expect(commands.at(-1)!.join(' ')).toContain('@cloudflare/vite-plugin@^2')
	})

	it('is warned about another Waku', async () => {
		const files = {
			...plain(),
			'package.json': manifest({ dependencies: { waku: '1.0.0-rc.7' } }),
			...installed({ waku: '1.0.0-rc.7' }),
		}
		const { warnings, commands } = await run(files)
		expect(warnings).toContain('this app has 1.0.0-rc.7')
		expect(commands[0]).toContain('waku@1.0.0-rc.8')
		expect(commands.at(-1)).toEqual(['npm', 'i', '--save-exact', 'waku@1.0.0-rc.8'])
	})
})

describe('an app on Cloudflare', () => {
	it('keeps its comments, plugins and other settings', async () => {
		const { file, output } = await run({ ...onCloudflare(), ...installed() })
		expect(file('waku.config.ts')).toBe(`import { stet } from '@obelism/stet/vite'
import { defineConfig } from 'waku/config'

import { banner } from './banner.ts'

export default defineConfig({
	vite: {
		// Kept as it is
		define: { __BUILT__: '1' },
		...stet({ plugins: [
			banner(),
		] }),
	},
})
`)
		const wrangler = file('wrangler.jsonc')!
		expect(wrangler).toContain('// The name of the Worker')
		expect(wrangler).toContain('// Waku wrote this')
		expect(wrangler).not.toContain('"main"')
		expect(wrangler).toContain('"Revalidator": { "type": "durable-object", "storage": "sqlite" },')
		expect(errorsOf(wrangler)).toEqual([])
		expect(output).not.toContain('hunter2')
		expect(output).not.toContain('after `waku build`')
	})

	it.each([
		['plugins: [cloudflare()]', 'vite: stet()'],
		[
			'plugins: [cloudflare({ remoteBindings: false }), a()]',
			'vite: stet({ remoteBindings: false, plugins: [a()] })',
		],
		[
			'plugins: [a(), cloudflare()], define: {}',
			'vite: { ...stet({ plugins: [a()] }), define: {} }',
		],
		['resolve: {}', 'vite: { ...stet(), resolve: {} }'],
	])('edits vite: { %s }', async (vite, expected) => {
		const code = vite.includes('cloudflare')
			? "import { cloudflare } from '@cloudflare/vite-plugin'\n"
			: ''
		const { file } = await run({
			...plain(),
			'waku.config.ts': `${code}export default { vite: { ${vite} } }\n`,
			...installed(),
		})
		expect(file('waku.config.ts')).toBe(
			`import { stet } from '@obelism/stet/vite'\n${code ? '' : '\n'}export default { ${expected} }\n`,
		)
	})

	it.each([
		['a function', 'export default () => ({})', 'not a written out object'],
		['a spread', 'export default { ...base }', 'has a spread'],
		['environments', 'export default { vite: { environments: {} } }', 'vite.environments'],
		[
			'options of cloudflare()',
			"import { cloudflare } from '@cloudflare/vite-plugin'\nexport default { vite: { plugins: [cloudflare({ persistState: false })] } }",
			'persistState',
		],
		[
			'cloudflare() in a variable',
			"import { cloudflare } from '@cloudflare/vite-plugin'\nconst cf = cloudflare()\nexport default { vite: { plugins: [cf] } }",
			"can't be followed",
		],
		[
			'cloudflare() behind a condition',
			"import { cloudflare } from '@cloudflare/vite-plugin'\nexport default { vite: { plugins: [dev && cloudflare()] } }",
			"can't be followed",
		],
		[
			'cloudflare() in a spread',
			"import { cloudflare } from '@cloudflare/vite-plugin'\nexport default { vite: { plugins: [...[cloudflare()]] } }",
			"can't be followed",
		],
	])('leaves a config with %s alone', async (_, code, reason) => {
		const { file, notes } = await run({
			...plain(),
			'waku.config.ts': `${code}\n`,
			...installed(),
		})
		expect(file('waku.config.ts')).toBeUndefined()
		expect(notes).toContain('Change waku.config.ts yourself')
		expect(notes).toContain(reason)
	})

	it('moves spread and conditional plugins as they are, and says what to check', async () => {
		const { file, notes } = await run({
			...plain(),
			'waku.config.ts':
				'export default { vite: { plugins: [...docs(react()), dev && inspect()] } }\n',
			...installed(),
		})
		expect(file('waku.config.ts')).toContain(
			'vite: stet({ plugins: [...docs(react()), dev && inspect()] })',
		)
		expect(notes).toContain(
			'Check that docs(react()) in waku.config.ts adds no cloudflare() plugin',
		)
	})

	it('adds a migration where there are migrations', async () => {
		const { file } = await run({
			...onCloudflare(),
			'wrangler.json': `{
	"name": "my-app",
	"migrations": [{ "tag": "v2", "new_sqlite_classes": ["Room"] }]
}
`,
			...installed(),
		})
		const planned = file('wrangler.json')!
		expect(() => JSON.parse(planned) as unknown).not.toThrow()
		expect((JSON.parse(planned) as { migrations: unknown[] }).migrations[1]).toEqual({
			tag: 'v3',
			new_sqlite_classes: ['RateLimiter', 'Revalidator'],
		})
		expect(errorsOf(planned)).toEqual([])
	})

	it('says what the build no longer does by itself', async () => {
		const { notes } = await run({
			...plain(),
			'waku.config.ts': "process.env.SITE_KEY ??= 'x'\nexport default {}\n",
			'package.json': manifest({
				scripts: {
					build: 'waku build && node merge.js',
					'deploy:cron': 'wrangler deploy --config workers/cron/wrangler.jsonc',
					'deploy:staging': 'wrangler deploy --env staging',
				},
			}),
			...installed(),
		})
		expect(notes).toContain('CLOUDFLARE_INCLUDE_PROCESS_ENV')
		expect(notes).toContain('after `waku build` (build)')
		expect(notes).toContain('deploy:staging: deploy what the build wrote')
		expect(notes).not.toContain('deploy:cron')
	})

	it('says what to do with a Worker entry of its own', async () => {
		const files = {
			...onCloudflare(),
			'wrangler.jsonc': `{
	"name": "my-app",
	"main": "./src/worker.ts",
	"triggers": { "crons": ["0 * * * *"] },
	"ai": { "binding": "AI" },
	"placement": { "mode": "smart" },
	"no_bundle": true,
}
`,
			'src/worker.ts': 'export default { async scheduled() {} }\n',
			'src/middleware/redirects.ts': 'export default () => {}\n',
			...installed(),
		}
		const { file, notes } = await run(files)
		expect(file('wrangler.jsonc')).toContain('"main": "./src/worker.ts"')
		expect(notes).toContain('src/worker.ts is your own Worker entry (scheduled)')
		expect(notes).toContain("export * from '@obelism/stet/entry'")
		expect(notes).toContain('remoteBindings: false')
		expect(notes).toContain('`placement`')
		expect(notes).toContain('Remove no_bundle')
		expect(notes).toContain('src/middleware/{redirects.ts}')
	})

	it("reports what Stet can't work with", async () => {
		const files = {
			...onCloudflare(),
			'wrangler.jsonc': `{
	"cache": { "enabled": false },
	"assets": { "binding": "FILES" },
	"env": { "staging": { "version_metadata": { "binding": "BUILD" } } },
}
`,
			...installed(),
		}
		await expect(run(files)).rejects.toThrow(
			/"assets.binding" "FILES"[\s\S]*"cache.enabled"[\s\S]*env.staging: rename/,
		)
	})

	it('lists the lines for a wrangler.toml', async () => {
		const files = {
			...plain(),
			'wrangler.toml': `name = "my-app"
main = "./src/waku.server"

[[migrations]]
tag = "v1"
new_sqlite_classes = [
	"Room",
]
`,
			...installed(),
		}
		const { file, notes } = await run(files)
		expect(file('wrangler.toml')).toBeUndefined()
		expect(file('wrangler.jsonc')).toBeUndefined()
		expect(notes).toContain('tag = "v2"')
		expect(notes).toContain('Remove `main = "./src/waku.server"`')
	})

	it('keeps a cloudflare.config.ts', async () => {
		const files = {
			...plain(),
			'cloudflare.config.ts': "export default { worker: { name: 'my-app' } }\n",
			...installed(),
		}
		const { file, notes } = await run(files)
		expect(file('cloudflare.config.ts')).toBeUndefined()
		expect(notes).toContain("Revalidator: { type: 'durable-object'")
		await expect(run({}, { cloudflare: 1 })).rejects.toThrow('keeps its own Cloudflare setup')
	})

	it('can not have plugin 2 with a Wrangler config only', async () => {
		const files = { ...onCloudflare(), ...installed({ '@cloudflare/vite-plugin': '2.2.3' }) }
		await expect(run(files)).rejects.toThrow('does not read wrangler.jsonc')
	})
})

describe('the app', () => {
	it('can have another srcDir', async () => {
		const files = {
			'package.json': manifest(),
			'waku.config.ts': `import { defineConfig } from 'waku/config'

export default defineConfig({ srcDir: './app' })
`,
			'app/pages/index.tsx': PAGES['src/pages/index.tsx']!,
			...installed(),
		}
		const { file, notes } = await run(files)
		expect(file('app/stet.ts')).toContain('bypass')
		expect(file('waku.config.ts')).toContain("srcDir: './app', vite: stet()")
		expect(notes).toContain('Pages in app/pages')
	})

	it('can be in a pnpm workspace with a catalog', async () => {
		const files = {
			'pnpm-workspace.yaml': 'packages:\n  - apps/*\ncatalog:\n  waku: 1.0.0-rc.7\n',
			'pnpm-lock.yaml': '',
			'apps/web/package.json': manifest({
				dependencies: { waku: 'catalog:', react: 'catalog:', 'react-dom': 'catalog:' },
			}),
			...installed({ waku: '1.0.0-rc.7' }),
		}
		const { commands, notes } = await run(files, { app: 'apps/web' })
		expect(commands[0]!.slice(0, 2)).toEqual(['pnpm', 'add'])
		expect(commands.flat().join(' ')).not.toContain('waku@')
		expect(notes).toContain('waku is "catalog:" here')
		expect(notes).toContain('../../pnpm-workspace.yaml')
		expect(notes).not.toContain('react is "catalog:"')
	})

	it('goes by package.json when node_modules is behind it', async () => {
		const files = {
			...onCloudflare(),
			'package.json': manifest({
				devDependencies: { wrangler: '^4.177.0', '@cloudflare/vite-plugin': '^1.72.4' },
			}),
			...installed({ waku: '1.0.0-rc.5', wrangler: '4.100.0' }),
		}
		const { warnings, commands } = await run(files)
		expect(warnings).toBe('')
		expect(commands.flat().join(' ')).not.toContain('wrangler@')
	})

	it('can use Stet already', async () => {
		const files = {
			...plain(),
			'waku.config.ts':
				"import { stet } from '@obelism/stet/vite'\nexport default { vite: stet() }\n",
			...installed(),
		}
		expect((await run(files)).output).toContain('already uses Stet')
	})

	it.each([
		['no package.json', {}, 'no package.json'],
		['no Waku', { 'package.json': '{}' }, 'no Waku app'],
		['nothing installed', plain(), 'Run npm install'],
		[
			'a config with a syntax error',
			{ ...plain(), 'waku.config.ts': 'export default {', ...installed() },
			'syntax error',
		],
	])('can not be planned with %s', async (_, files, reason) => {
		await expect(run(files)).rejects.toThrow(reason)
	})
})
