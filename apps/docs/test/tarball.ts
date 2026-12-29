// Follows Getting started, as in `fixtures/`, with the packed package, as someone outside this repository.
// `TARBALL_KEEP=1` leaves the app behind.
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { PACKAGE } from '../src/site.ts'
import { commands, files } from './blocks.ts'

const repo = fileURLToPath(new URL('../../..', import.meta.url))
const markdown = readFileSync(join(repo, 'apps/docs/test/fixtures/getting-started.md'), 'utf8')
const root = mkdtempSync(join(tmpdir(), 'stet-tarball-'))
const app = join(root, 'app')

const write = (file: string, content: string) => {
	mkdirSync(dirname(join(app, file)), { recursive: true })
	writeFileSync(join(app, file), content)
}
const run = (command: string, cwd = app) => {
	console.log(`$ ${command}`)
	execFileSync('bash', ['-ec', command], { cwd, stdio: 'inherit' })
}
const output = (command: string) =>
	execFileSync('bash', ['-ec', command], { cwd: app, encoding: 'utf8' })

/** Stands in for the runtime, so that Node can import the package. */
const SINGLE_INSTANCE = `import { registerHooks } from 'node:module'

const stub = \`export const env = { VERSION: { id: 'v' } }
export const exports = {}
export const cache = {}
export const waitUntil = () => {}
export class WorkerEntrypoint {
	constructor(ctx, env) {
		Object.assign(this, { ctx, env })
	}
}
export class DurableObject extends WorkerEntrypoint {}\`

const stubs = {
	'cloudflare:workers': stub,
	'virtual:stet/pages': 'export const isStatic = false; export const files = []; export const declared = {}; export const srcDir = "src"',
	// Loads only inside a React Server Components build
	'waku/router/server': 'export const requestRedirect = () => {}',
}

registerHooks({
	resolve: (specifier, context, next) =>
		specifier in stubs
			? { url: 'data:text/javascript,' + encodeURIComponent(stubs[specifier]), shortCircuit: true }
			: next(specifier, context),
})

const { defineData } = await import('${PACKAGE}')
const { Data } = await import('${PACKAGE}/worker')
let loaded = false
// Failing the load ends the request before it needs any binding
const load = async () => {
	loaded = true
	throw new Error('stop here')
}
defineData({ name: 'one', maxAge: 1, tags: () => [], load })
console.error = console.warn = () => {}
const data = new Data({ props: { name: 'one', version: 1, args: '[{}]' } }, {})
await data.fetch(new Request('https://data.internal/one')).catch(() => {})
if (!loaded) {
	throw new Error('The entry points do not share their definitions')
}
`

const freePort = () =>
	new Promise<number>((resolve) => {
		const server = createServer().listen(0, () => {
			const { port } = server.address() as { port: number }
			server.close(() => resolve(port))
		})
	})

/** One request per kind of page, to the built app. */
const serves = async () => {
	const port = await freePort()
	const server = spawn(
		'npx',
		['wrangler', 'dev', '--port', String(port), '--inspector-port', '0'],
		{
			cwd: app,
			detached: true,
			stdio: 'inherit',
		},
	)
	const get = async (path: string) => {
		const response = await fetch(`http://127.0.0.1:${port}${path}`, {
			signal: AbortSignal.timeout(30_000),
		})
		return { response, body: (await response.text()).replaceAll('<!-- -->', '') }
	}
	const expect = (ok: boolean, what: string) => {
		if (!ok) {
			throw new Error(`The built app: ${what}`)
		}
	}
	try {
		for (let tries = 0; ; tries++) {
			const up = await get('/').catch(() => null)
			if (up) {
				expect(up.response.status === 200, `/ answered ${up.response.status}`)
				break
			}
			expect(tries < 120 && server.exitCode === null, 'it did not start')
			await sleep(500)
		}
		const rendered = async (path: string) => {
			const { response, body } = await get(path)
			expect(response.status === 200, `${path} answered ${response.status}`)
			const time = body.match(/Page rendered ([\d:.TZ-]+)|Rendered ([\d:.TZ-]+)/)
			expect(!!time, `${path} did not render`)
			return { time: time![0], headers: response.headers }
		}
		// No Workers Cache locally, so a repeat is no hit: only the headers tell the pages apart
		const cached = await rendered('/products/boots')
		expect(!cached.headers.get('cache-control')?.includes('no-store'), 'the cached page is not')
		const now = await rendered('/now')
		await sleep(10)
		expect(now.time !== (await rendered('/now')).time, 'the dynamic page did not render again')
		expect(!!now.headers.get('cache-control')?.includes('no-store'), '/now is cacheable')
		const missing = await get('/nope')
		expect(missing.response.status === 404, `/nope answered ${missing.response.status}`)
	} finally {
		process.kill(-server.pid!, 'SIGTERM')
	}
}

try {
	run(`npm pack -w ${PACKAGE} --pack-destination ${root}`, repo)
	const tarball = join(
		root,
		readdirSync(root).find((file) => file.endsWith('.tgz'))!,
	)

	for (const { file, code } of files(markdown)) {
		write(file, code)
	}
	const installs = commands(markdown).filter((code) => code.startsWith('npm install'))
	if (!installs.some((code) => code.includes(`npm install ${PACKAGE} `))) {
		throw new Error('Getting started does not install the package')
	}
	for (const code of installs) {
		run(code.replace(`npm install ${PACKAGE} `, `npm install ${tarball} `))
	}
	// Not in Getting started: the fourth entry point
	write(
		'src/pages/photo.tsx',
		`import Image from '${PACKAGE}/image'

export default function PhotoPage() {
	return <Image src="https://images.example.com/a.jpg" alt="" width={800} height={450} />
}

export const getConfig = async () => ({ render: 'static' }) as const
`,
	)

	run('npm run typecheck')
	const source = output('npx tsc --noEmit --listFiles')
		.split('\n')
		.filter((file) => file.includes(`node_modules/${PACKAGE}/`) && !file.endsWith('.d.ts'))
	if (source.length) {
		throw new Error(`The app typechecks the package's source: ${source.join(', ')}`)
	}
	run('npm run build')
	run('npx wrangler deploy --dry-run')
	await serves()

	const built = readdirSync(join(app, 'dist'), { recursive: true, encoding: 'utf8' })
		.filter((file) => file.endsWith('.js'))
		.map((file) => readFileSync(join(app, 'dist', file), 'utf8'))
		.join('\n')
	const registries = built.split('is defined twice').length - 1
	if (registries !== 1) {
		throw new Error(`The build holds ${registries} data registries, not one`)
	}
	if (!/"\.\/pages\/products\/\[handle\]\.tsx":\s*\{\s*"?maxAge"?: ?300/.test(built)) {
		throw new Error("The build lacks the `pageCache` of Getting started's cached page")
	}
	if (built.includes('[Image] ')) {
		throw new Error('The build holds warnings that are for development only')
	}
	writeFileSync(join(app, 'single-instance.mjs'), SINGLE_INSTANCE)
	run('node single-instance.mjs')
	rmSync(join(app, 'single-instance.mjs'))
	console.log('The packed package works')
} finally {
	if (process.env.TARBALL_KEEP) {
		console.log(`Kept ${root}`)
	} else {
		rmSync(root, { recursive: true, force: true })
	}
}
