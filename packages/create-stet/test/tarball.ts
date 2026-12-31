// Creates an app of each setup with the packed packages, then checks, builds and
// serves it. Then adopts existing apps with `adopt --yes`, and undoes two.
// `TARBALL_KEEP=1` leaves the apps behind.
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createHttpServer } from 'node:http'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { versions } from '../scripts/versions.ts'
import { APPS, manifest, write } from './fixtures.ts'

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

/** As `run`, but leaves this process free to serve the registry. */
const runAsync = (command: string, cwd: string) =>
	new Promise<string>((resolve, reject) => {
		console.log(`$ ${command}`)
		const child = spawn('bash', ['-ec', command], { cwd, stdio: ['ignore', 'pipe', 'inherit'] })
		let output = ''
		child.stdout.on('data', (chunk: Buffer) => {
			output += chunk
			process.stdout.write(chunk)
		})
		child.on('close', (code) =>
			code ? reject(new Error(`${command} exited with ${code}`)) : resolve(output),
		)
	})

/** The `@obelism` packages of npm, with the packed Stet as its only one. */
async function registry(tarball: string) {
	const stet = JSON.parse(readFileSync(join(repo, 'packages/stet/package.json'), 'utf8')) as {
		name: string
		version: string
	}
	const integrity = `sha512-${createHash('sha512').update(readFileSync(tarball)).digest('base64')}`
	const server = createHttpServer((request, response) => {
		const url = `http://${request.headers.host}`
		if (request.url === '/stet.tgz') {
			response.end(readFileSync(tarball))
			return
		}
		response.setHeader('content-type', 'application/json')
		response.end(
			JSON.stringify({
				name: stet.name,
				'dist-tags': { latest: stet.version },
				versions: { [stet.version]: { ...stet, dist: { tarball: `${url}/stet.tgz`, integrity } } },
			}),
		)
	})
	await new Promise<void>((resolve) => server.listen(0, resolve))
	return server
}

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
	const npm = await registry(stet)
	const { port } = npm.address() as { port: number }
	const git = 'git -c user.name=Test -c user.email=test@example.com -c commit.gpgsign=false'
	const older = () => ({
		...APPS.plain(),
		'package.json': manifest().replace('"waku": "1.0.0-rc.8"', '"waku": "1.0.0-rc.7"'),
	})
	for (const { name, files, flags, undo } of [
		{ name: 'on-cloudflare', files: APPS.onCloudflare, flags: '', undo: true },
		{ name: 'plain-v2', files: APPS.plain, flags: '--cloudflare 2', undo: false },
		{ name: 'on-rc7', files: older, flags: '', undo: true },
	]) {
		const app = join(root, name)
		await write(app, {
			...files(),
			'.gitignore': 'node_modules\ndist\n.wrangler\n',
			// The version that is being released is not on npm yet
			'.npmrc': `@obelism:registry=http://localhost:${port}/\n`,
		})
		run(
			`git init --quiet && npm install --no-audit --no-fund && git add -A && ${git} commit --quiet -m app`,
			app,
		)
		const command = `npm exec --yes --package=${tarball('obelism-create-stet-')}`
		const status = () => execFileSync('git', ['status', '--porcelain'], { cwd: app }).toString()
		// Without `--`, npm takes the flags for itself
		for (const [flag, expected] of [
			['--dry-run', 'Nothing was changed. By hand'],
			['--yes', 'no terminal to ask on'],
		]) {
			const output = await runAsync(`${command} create-stet adopt ${flag} </dev/null`, app)
			if (!output.includes(expected!) || status()) {
				throw new Error(`${name}: ${flag} without -- did not leave the app alone`)
			}
		}
		// Flags that would change the install inside, if it got them
		const output = await runAsync(
			`${command} --no-save --no-package-lock --ignore-scripts -- create-stet adopt --yes ${flags}`,
			app,
		)
		if (!status().includes('package-lock.json')) {
			throw new Error(`${name}: the install did not write the lockfile`)
		}
		const { dependencies } = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8')) as {
			dependencies: Record<string, string>
		}
		const installed = JSON.parse(
			readFileSync(join(app, 'node_modules/@obelism/stet/package.json'), 'utf8'),
		) as { version: string }
		if (dependencies.waku !== versions()[1].dependencies.waku) {
			throw new Error(`${name}: waku is ${dependencies.waku}`)
		}
		console.log(`${name}: Stet ${installed.version}, built by adopt`)
		const home: [string, string][] = [['/', 'Home']]
		if (flags) {
			run('npx cf deploy --prebuilt --dry-run', app)
			// The app has no config for `vite preview`
			await write(app, { 'vite.config.ts': template('template-cf/vite.config.ts') })
			await renders(app, ['vite', 'preview', '--strictPort'], home)
		} else {
			run('npx wrangler deploy --dry-run', app)
			run('npx @obelism/stet config', app)
			await renders(app, ['wrangler', 'dev', '--inspector-port', '0'], home)
		}
		if (!undo) {
			continue
		}
		const lines = output.split('To undo, in this folder:\n')[1]!.split('\n\n')[0]!
		await runAsync(lines, app)
		const left = execFileSync('git', ['status', '--porcelain'], { cwd: app, encoding: 'utf8' })
		if (left) {
			throw new Error(`${name}: undoing left\n${left}`)
		}
		run('npm run build', app)
	}
	npm.close()
	console.log('Adopted apps build and render, and can be undone')
} finally {
	if (process.env.TARBALL_KEEP) {
		console.log(`Kept ${root}`)
	} else {
		rmSync(root, { recursive: true, force: true })
	}
}
