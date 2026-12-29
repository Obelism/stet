// Creates an app with the packed packages, then checks, builds and serves it.
// `TARBALL_KEEP=1` leaves the apps behind.
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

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

// Nothing is cached locally, so this shows that pages render, not that they are
async function renders(app: string, pages: [path: string, text: string][]) {
	const port = await freePort()
	const server = spawn(
		'npx',
		['wrangler', 'dev', '--port', String(port), '--inspector-port', '0'],
		{ cwd: app, detached: true, stdio: 'inherit' },
	)
	try {
		for (const [path, text] of pages) {
			for (let tries = 0; ; tries++) {
				const response = await fetch(`http://127.0.0.1:${port}${path}`, {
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

	for (const [name, flag, pages] of [
		[
			'my-app',
			'',
			[
				['/', 'It works'],
				['/cached', 'Read at 2'],
			],
		],
		['my-site', '--static', [['/', 'It works']]],
	] satisfies [string, string, [string, string][]][]) {
		run(
			`npm exec --yes --package=${tarball('obelism-create-stet-')} -- create-stet ${name} ${flag}`,
			root,
		)
		const app = join(root, name)
		const manifest = join(app, 'package.json')
		const content = readFileSync(manifest, 'utf8')
		// The version that is being released is not on npm yet
		writeFileSync(manifest, content.replace(/("@obelism\/stet": )"[^"]+"/, `$1"file:${stet}"`))
		run('npm install --no-audit --no-fund', app)
		run('npm run typecheck', app)
		run('npm run build', app)
		run('npx wrangler deploy --dry-run', app)
		run('npx @obelism/stet config', app)
		await renders(app, pages)
	}
	console.log('New apps from the packed packages build and render')
} finally {
	if (process.env.TARBALL_KEEP) {
		console.log(`Kept ${root}`)
	} else {
		rmSync(root, { recursive: true, force: true })
	}
}
