// Creates an app on `@cloudflare/vite-plugin` 2 with the packed package, then
// builds, serves and dry-run deploys it, without Cloudflare credentials.
// `TARBALL_KEEP=1` leaves the app behind.
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { PLUGIN_V2 } from '../../create-stet/scripts/versions.ts'

const repo = fileURLToPath(new URL('../../..', import.meta.url))
const { '@cloudflare/vite-plugin': PLUGIN, cf: CF } = PLUGIN_V2
const VITE = '8.4.6'
const WRANGLER = '4.177.0'
const WAKU_CONFIG = (vite: string) => `import { stet } from '@obelism/stet/vite'
import { defineConfig } from 'waku/config'

export default defineConfig({ vite: ${vite} })
`
const root = mkdtempSync(join(tmpdir(), 'stet-plugin-v2-'))
const app = join(root, 'app')
const output = join(app, '.cloudflare/output/v1/workers/default')
const env = { ...process.env, CI: 'true' }
for (const name of ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_API_KEY', 'CLOUDFLARE_ENV']) {
	delete env[name]
}

const run = (command: string, cwd: string) => {
	console.log(`$ ${command}`)
	execFileSync('bash', ['-ec', command], { cwd, env, stdio: 'inherit' })
}
const assert: (value: unknown, message: string) => asserts value = (value, message) => {
	if (!value) {
		throw new Error(message)
	}
}
const freePort = () =>
	new Promise<number>((resolve) => {
		const server = createServer().listen(0, () => {
			const { port } = server.address() as { port: number }
			server.close(() => resolve(port))
		})
	})
const write = (files: Record<string, string>, folder = app) => {
	for (const [file, code] of Object.entries(files)) {
		mkdirSync(dirname(join(folder, file)), { recursive: true })
		writeFileSync(join(folder, file), code)
	}
}

/** Runs a command that has to fail, and returns what it said. */
function fails(command: string, message: string) {
	console.log(`$ ${command}`)
	const { status, stdout, stderr } = spawnSync('bash', ['-c', command], {
		cwd: app,
		env,
		encoding: 'utf8',
		timeout: 120_000,
	})
	const said = stdout + stderr
	assert(status !== 0 && said.includes(message), `No failure with "${message}":\n${said}`)
	console.log(`failed, with "${message}"`)
}

function nothingToDeploy() {
	assert(!existsSync(join(output, 'worker.config.json')), 'worker.config.json is still there')
	fails('npx cf deploy --prebuilt --dry-run', 'worker.config.json')
}

/** Stops a build during its static step, as Ctrl+C does. */
async function interrupted() {
	write({
		'src/pages/slow.tsx': `export default async function Slow() {
	await new Promise((resolve) => setTimeout(resolve, 60_000))
	return <h1>Slow</h1>
}

export const getConfig = async () => ({ render: 'static' }) as const
`,
	})
	console.log('$ npx waku build, then SIGINT')
	const build = spawn(join(app, 'node_modules/.bin/waku'), ['build'], {
		cwd: app,
		env,
		detached: true,
		stdio: 'inherit',
	})
	const closed = new Promise<NodeJS.Signals | number>((resolve) =>
		build.once('close', (code, signal) => resolve(signal ?? code!)),
	)
	let token: string | undefined
	try {
		for (let tries = 0; !token; tries++) {
			assert(tries < 600 && build.exitCode === null, 'The static build did not start')
			await sleep(200)
			try {
				const config = JSON.parse(readFileSync(join(output, 'worker.config.json'), 'utf8')) as {
					env?: Record<string, { value?: string }>
				}
				token = config.env?.WAKU_INTERNAL_BUILD_TOKEN?.value
			} catch {
				// Not written yet
			}
		}
		// Until the page is being rendered
		await sleep(1000)
	} finally {
		process.kill(-build.pid!, 'SIGINT')
	}
	const end = await closed
	// Miniflare's exit hook turns the signal into its exit code
	assert(end === 'SIGINT' || end === 130, `The build ended with ${end}, not by SIGINT`)
	for (const file of readdirSync(join(app, '.cloudflare'), { recursive: true, encoding: 'utf8' })) {
		const path = join(app, '.cloudflare', file)
		assert(
			!statSync(path).isFile() || !readFileSync(path).includes(token),
			`The build token is in .cloudflare/${file}`,
		)
	}
	nothingToDeploy()
	rmSync(join(app, 'src/pages/slow.tsx'))
}

/** Two apps in one workspace, one on each version, with `hoisted` at the root. */
function workspace(hoisted: 1 | 2, tarball: string) {
	const folder = join(root, `workspace-${hoisted}`)
	const plugin = { 1: '1.72.4', 2: PLUGIN }
	const own = hoisted === 1 ? 2 : 1
	const manifest = (name: string, version: 1 | 2) =>
		JSON.stringify({
			name,
			private: true,
			type: 'module',
			devDependencies: {
				'@cloudflare/vite-plugin': plugin[version],
				...(version === 1 ? { wrangler: WRANGLER } : { cf: CF }),
			},
		})
	write(
		{
			'package.json': JSON.stringify({
				name: 'workspace',
				private: true,
				workspaces: ['v1', 'v2'],
				dependencies: {
					'@obelism/stet': `file:${tarball}`,
					react: '19.3.1',
					'react-dom': '19.3.1',
					'react-server-dom-webpack': '19.3.1',
					waku: '1.0.0-rc.8',
				},
				devDependencies: {
					'@cloudflare/vite-plugin': plugin[hoisted],
					...(hoisted === 1 ? { wrangler: WRANGLER } : { cf: CF }),
					vite: VITE,
				},
				allowScripts: { esbuild: true, workerd: true },
			}),
			'v1/package.json': manifest('app-v1', 1),
			'v2/package.json': manifest('app-v2', 2),
			'v1/waku.config.ts': WAKU_CONFIG('stet()'),
			// Static: nothing that version 1 would miss in it, were it read with that
			'v2/waku.config.ts': WAKU_CONFIG('stet({ static: true })'),
			'v1/wrangler.jsonc': JSON.stringify({
				name: 'app-v1',
				compatibility_date: '2026-12-17',
				exports: {
					RateLimiter: { type: 'durable-object', storage: 'sqlite' },
					Revalidator: { type: 'durable-object', storage: 'sqlite' },
				},
			}),
			'v2/cloudflare.config.ts': `export default {
	worker: { name: 'app-v2', compatibilityDate: '2026-12-17' },
}
`,
			'v1/src/pages/index.tsx': PAGE('One'),
			'v2/src/pages/index.tsx': PAGE('Two'),
		},
		folder,
	)
	run('npm install --no-audit --no-fund', folder)
	assert(
		existsSync(join(folder, `v${own}/node_modules/@cloudflare/vite-plugin`)),
		`npm did not give v${own} a plugin of its own`,
	)
	for (const version of ['v1', 'v2']) {
		run('npx waku build', join(folder, version))
	}
	assert(
		existsSync(join(folder, 'v1/dist/server/wrangler.json')) &&
			!existsSync(join(folder, 'v1/.cloudflare')),
		`With ${hoisted} hoisted, the app on version 1 was not built with it`,
	)
	assert(
		existsSync(join(folder, 'v2/.cloudflare/output/v1/workers/default/worker.config.json')) &&
			!existsSync(join(folder, 'v2/dist/server/wrangler.json')),
		`With ${hoisted} hoisted, the app on version 2 was not built with it`,
	)
}

type Expected = [path: string, status: number, text: string]

async function serves(args: string[], pages: Expected[]) {
	const port = await freePort()
	console.log(`$ npx ${args.join(' ')} --port ${port}`)
	const server = spawn('npx', [...args, '--port', String(port)], {
		cwd: app,
		env,
		detached: true,
		stdio: 'inherit',
	})
	const closed = new Promise((resolve) => server.once('close', resolve))
	try {
		for (const [path, status, text] of pages) {
			for (let tries = 0; ; tries++) {
				const response = await fetch(`http://localhost:${port}${path}`, {
					signal: AbortSignal.timeout(60_000),
				}).catch(() => null)
				if (response) {
					const body = (await response.text()).replaceAll('<!-- -->', '')
					assert(
						response.status === status && body.includes(text),
						`${path} answered ${response.status}, not ${status} with "${text}"`,
					)
					console.log(`${path} answered ${status}, with "${text}"`)
					break
				}
				assert(tries < 120 && server.exitCode === null, `${args.join(' ')} did not start`)
				await sleep(500)
			}
		}
	} finally {
		process.kill(-server.pid!, 'SIGTERM')
		await closed
	}
}

type Config = {
	manifest: { mainModule: string; modules?: Record<string, unknown> }
	env: Record<string, { type: string }>
	assets: Record<string, string>
	cache?: object
	exports?: Record<string, object>
}

/** The files of the Build Output, after checking what has to hold for any app. */
function built() {
	for (const stray of ['wrangler.jsonc', '.wrangler', 'dist/server/wrangler.json']) {
		assert(!existsSync(join(app, stray)), `The build wrote ${stray}`)
	}
	const config = JSON.parse(readFileSync(join(output, 'worker.config.json'), 'utf8')) as Config
	assert(config.manifest.mainModule === 'worker.js', 'The Worker does not start at worker.js')
	assert(!config.env.WAKU_INTERNAL_BUILD_TOKEN, 'The build token is in the output')
	for (const name of Object.keys(config.manifest.modules ?? {})) {
		assert(existsSync(join(output, 'bundle', name)), `The manifest names a missing ${name}`)
	}
	const files = (folder: string) =>
		readdirSync(join(output, folder), { recursive: true, encoding: 'utf8' })
	return { config, bundle: files('bundle'), assets: files('assets') }
}

const PAGE = (title: string) => `export default function Page() {
	return <h1>${title}</h1>
}

export const getConfig = async () => ({ render: 'static' }) as const
`

try {
	run(`npm pack -w @obelism/stet --pack-destination ${root}`, repo)
	const tarball = readdirSync(root).find((file) => file.endsWith('.tgz'))!

	write({
		'package.json': JSON.stringify({
			name: 'stet-v2',
			private: true,
			type: 'module',
			dependencies: {
				'@obelism/stet': `file:${join(root, tarball)}`,
				react: '19.3.1',
				'react-dom': '19.3.1',
				'react-server-dom-webpack': '19.3.1',
				waku: '1.0.0-rc.8',
			},
			devDependencies: {
				'@cloudflare/vite-plugin': PLUGIN,
				cf: CF,
				vite: VITE,
			},
			allowScripts: { esbuild: true, workerd: true },
		}),
		'waku.config.ts': WAKU_CONFIG('stet()'),
		// Only for \`vite preview\`: Waku reads no Vite config
		'vite.config.ts': `import { cloudflare } from '@cloudflare/vite-plugin'

export default { plugins: [cloudflare({ inspectorPort: false })] }
`,
		'cloudflare.config.ts': `import { defineConfig } from 'cf/config'

export default defineConfig({
	worker: {
		name: 'stet-v2',
		compatibilityDate: '2026-12-17',
		exports: {
			RateLimiter: { type: 'durable-object', storage: 'sqlite' },
			Revalidator: { type: 'durable-object', storage: 'sqlite' },
		},
	},
})
`,
		'src/pages/index.tsx': `import text from '../only-static.txt'

export default function Home() {
	return <h1>It works {text}</h1>
}

export const getConfig = async () => ({ render: 'static' }) as const
`,
		'src/pages/cached.tsx': `import { getTime } from '../data/time'
import text from '../live.txt'

export default async function Cached() {
	return (
		<p>
			{text.trim()}, read at {await getTime()}
		</p>
	)
}

export const pageCache = { maxAge: 60, swr: 600 }

export const getConfig = async () => ({ render: 'dynamic' }) as const
`,
		'src/pages/404.tsx': PAGE('Nothing here'),
		'src/data/time.ts': `import { defineData } from '@obelism/stet'

export const getTime = defineData({
	name: 'time',
	maxAge: 60,
	tags: () => ['time'],
	load: async () => new Date().toISOString(),
})
`,
		'src/only-static.txt': 'ahead\n',
		'src/live.txt': 'Live\n',
	})
	run('npm install --no-audit --no-fund', app)

	const pages: Expected[] = [
		['/', 200, 'It works'],
		['/cached', 200, 'Live, read at 2'],
		['/missing', 404, 'Nothing here'],
	]
	run('npx waku build', app)
	// A second build finds the links of the first in `dist/`
	run('npx waku build', app)
	const { config, bundle, assets } = built()
	for (const [name, type] of Object.entries({
		ASSETS: 'assets',
		VERSION: 'version-metadata',
		DATA_FALLBACK: 'kv',
		RATE_LIMITER: 'durable-object',
		REVALIDATOR: 'durable-object',
	})) {
		assert(config.env[name]?.type === type, `The output has no ${name}`)
	}
	assert(config.cache && config.exports?.App && config.exports.Data, 'The cache is not set up')
	for (const file of ['index.html', '404.html', 'RSC/R/_root.txt']) {
		assert(assets.includes(file), `The build left out ${file}`)
	}
	const modules = (files: string[]) =>
		files.filter((file) => /(live|only-static).*\.txt$/.test(file))
	assert(
		modules(bundle).length === 1 && modules(bundle)[0]!.includes('live'),
		`The Worker has ${modules(bundle).join(', ') || 'no module'}, not only live.txt`,
	)
	assert(!modules(assets).length, 'A module of the Worker is served as a file')

	await serves(['vite', 'preview', '--strictPort'], pages)
	await serves(['waku', 'dev'], pages)
	run('npx cf deploy --prebuilt --dry-run', app)

	rmSync(join(app, 'src/pages/cached.tsx'))
	rmSync(join(app, 'src/data'), { recursive: true })
	write({ 'waku.config.ts': WAKU_CONFIG('stet({ static: true })') })
	run('npx waku build', app)
	const site = built()
	assert(!site.config.env.DATA_FALLBACK, 'A static site got a KV namespace')
	assert(site.config.assets.notFoundHandling === '404-page', 'A static site has no 404 page')
	await serves(['vite', 'preview', '--strictPort'], [pages[0]!, pages[2]!])
	run('npx cf deploy --prebuilt --dry-run', app)

	write({
		'src/pages/boom.tsx': `export default function Boom(): never {
	throw new Error('boom at build')
}

export const getConfig = async () => ({ render: 'static' }) as const
`,
	})
	fails('npx waku build', 'boom at build')
	nothingToDeploy()
	rmSync(join(app, 'src/pages/boom.tsx'))
	await interrupted()

	rmSync(join(app, 'cloudflare.config.ts'))
	write({ 'wrangler.jsonc': '{ "name": "stet-v2", "compatibility_date": "2026-12-17" }\n' })
	for (const command of ['npx waku build', 'npx waku dev --port 0']) {
		fails(command, '[stet] @cloudflare/vite-plugin 2 does not read wrangler.jsonc')
	}

	for (const hoisted of [1, 2] as const) {
		workspace(hoisted, join(root, tarball))
	}
	console.log('An app on @cloudflare/vite-plugin 2 builds, serves and deploys as a dry run')
} finally {
	if (process.env.TARBALL_KEEP) {
		console.log(`Kept ${root}`)
	} else {
		rmSync(root, { recursive: true, force: true })
	}
}
