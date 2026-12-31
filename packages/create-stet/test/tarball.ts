// Creates an app of each setup with the packed packages, then checks, builds and
// serves it. Then adopts two existing apps, applying their plans by hand.
// `TARBALL_KEEP=1` leaves the apps behind.
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { versions } from '../scripts/versions.ts'
import { find } from '../src/adopt-find.ts'
import { plan } from '../src/adopt-plan.ts'
import type { CloudflarePlugin } from '../src/scaffold.ts'
import { APPS, write } from './fixtures.ts'

const repo = fileURLToPath(new URL('../../..', import.meta.url))
const root = mkdtempSync(join(tmpdir(), 'stet-create-'))

const run = (command: string, cwd: string) => {
	console.log(`$ ${command}`)
	execFileSync('bash', ['-ec', command], { cwd, stdio: 'inherit' })
}
const freePort = () =>
	new Promise<number>((resolve) => {
		const server = createServer().listen(0, () => {
			const { port } = server.address() as { port: number }
			server.close(() => resolve(port))
		})
	})

// A cached catch-all at the root matches every path, the build's own request too
const CATCH_ALL = {
	'about.tsx': `export default function About() {
	return <h1>About</h1>
}

export const getConfig = async () => ({ render: 'static' }) as const
`,
	'[slug].tsx': `export default function Any() {
	return <h1>Any other page</h1>
}

export const pageCache = { maxAge: 60, swr: 600 }

export const getConfig = async () => ({ render: 'dynamic' }) as const
`,
}
const BUILT_AHEAD = ['index.html', 'about/index.html', 'RSC/R/_root.txt', 'RSC/R/about.txt']

// Nothing is cached locally, so this shows that pages render, not that they are
async function renders(app: string, command: string[], pages: [path: string, text: string][]) {
	const port = await freePort()
	const server = spawn('npx', [...command, '--port', String(port)], {
		cwd: app,
		detached: true,
		stdio: 'inherit',
	})
	try {
		for (const [path, text] of pages) {
			for (let tries = 0; ; tries++) {
				const response = await fetch(`http://localhost:${port}${path}`, {
					signal: AbortSignal.timeout(30_000),
				}).catch(() => null)
				if (response) {
					const body = (await response.text()).replaceAll('<!-- -->', '')
					if (response.status !== 200 || !body.includes(text)) {
						throw new Error(`${path} answered ${response.status}, without "${text}"`)
					}
					break
				}
				if (tries > 120 || server.exitCode !== null) {
					throw new Error('The built app did not start')
				}
				await sleep(500)
			}
		}
	} finally {
		process.kill(-server.pid!, 'SIGTERM')
	}
}

try {
	run(`npm pack -w @obelism/stet -w @obelism/create-stet --pack-destination ${root}`, repo)
	const tarball = (name: string) =>
		join(
			root,
			readdirSync(root).find((file) => file.startsWith(name) && file.endsWith('.tgz'))!,
		)
	const stet = tarball('obelism-stet-')

	const page: [string, string] = ['/', 'It works']
	const cached: [string, string] = ['/cached', 'Read at 2']
	for (const { name, flags, pages, catchAll } of [
		{
			name: 'my-app',
			flags: '',
			catchAll: true,
			pages: [page, cached, ['/about', 'About'], ['/anything', 'Any other page']],
		},
		{ name: 'my-site', flags: '--static', pages: [page] },
		{ name: 'my-cf-app', flags: '--cloudflare 2', pages: [page, cached] },
		{ name: 'my-cf-site', flags: '--static --cloudflare 2', pages: [page] },
	] satisfies { name: string; flags: string; catchAll?: true; pages: [string, string][] }[]) {
		const cf = flags.includes('--cloudflare 2')
		// Without a terminal to ask on, also when this runs in one
		run(
			`npm exec --yes --package=${tarball('obelism-create-stet-')} -- create-stet ${name} ${flags} </dev/null`,
			root,
		)
		const app = join(root, name)
		const manifest = join(app, 'package.json')
		const content = readFileSync(manifest, 'utf8')
		// The version that is being released is not on npm yet
		writeFileSync(manifest, content.replace(/("@obelism\/stet": )"[^"]+"/, `$1"file:${stet}"`))
		run('npm install --no-audit --no-fund', app)
		if (catchAll) {
			for (const [file, code] of Object.entries(CATCH_ALL)) {
				writeFileSync(join(app, 'src/pages', file), code)
			}
		}
		run('npm run typecheck', app)
		run('npm run build', app)
		const missing = (catchAll ? BUILT_AHEAD : ['index.html']).filter(
			(file) => !existsSync(join(app, 'dist/public', file)),
		)
		if (missing.length) {
			throw new Error(`${name}: the build left out ${missing.join(', ')}`)
		}
		if (cf) {
			run('npx cf deploy --prebuilt --dry-run', app)
			await renders(app, ['vite', 'preview', '--strictPort'], pages)
		} else {
			run('npx wrangler deploy --dry-run', app)
			run('npx @obelism/stet config', app)
			await renders(app, ['wrangler', 'dev', '--inspector-port', '0'], pages)
		}
	}
	console.log('New apps from the packed packages build and render')

	const template = (path: string) => readFileSync(join(repo, 'packages/create-stet', path), 'utf8')
	for (const { name, app: files, cloudflare } of [
		{ name: 'on-cloudflare', app: APPS.onCloudflare, cloudflare: undefined },
		{ name: 'plain-v2', app: APPS.plain, cloudflare: 2 as CloudflarePlugin },
	]) {
		const app = join(root, name)
		await write(app, files())
		run('git init --quiet && npm install --no-audit --no-fund', app)
		const { steps } = plan(await find(app), {
			cloudflare,
			versions: versions(),
			templates: {
				1: template('template/wrangler.jsonc'),
				2: template('template-cf/cloudflare.config.ts'),
			},
		})
		for (const step of steps) {
			if (step.type === 'file') {
				await write(app, { [step.path]: step.after })
				continue
			}
			for (const command of step.commands) {
				// The version that is being released is not on npm yet
				const args = command.map((part) =>
					part.startsWith('@obelism/stet@') ? `file:${stet}` : part,
				)
				run(args.map((part) => `'${part}'`).join(' '), app)
			}
		}
		const { dependencies } = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8')) as {
			dependencies: Record<string, string>
		}
		if (dependencies.waku !== versions()[1].dependencies.waku) {
			throw new Error(`${name}: waku is ${dependencies.waku}`)
		}
		run('npm run build', app)
		const home: [string, string][] = [['/', 'Home']]
		if (cloudflare === 2) {
			run('npx cf deploy --prebuilt --dry-run', app)
			// The app has no config for `vite preview`
			await write(app, { 'vite.config.ts': template('template-cf/vite.config.ts') })
			await renders(app, ['vite', 'preview', '--strictPort'], home)
		} else {
			run('npx wrangler deploy --dry-run', app)
			run('npx @obelism/stet config', app)
			await renders(app, ['wrangler', 'dev', '--inspector-port', '0'], home)
		}
	}
	console.log('Adopted apps build and render')
} finally {
	if (process.env.TARBALL_KEEP) {
		console.log(`Kept ${root}`)
	} else {
		rmSync(root, { recursive: true, force: true })
	}
}
