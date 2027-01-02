// How long the hot paths of the package take in workerd: `npm run bench`, or
// `npm run bench -- revalidator` for those with that in their name.
// Timed from outside, as a deployed Worker's own clock stands still while it computes.
import { readFile } from 'node:fs/promises'
import { build } from 'esbuild'
import { Miniflare } from 'miniflare'
import { parseSync } from 'vite'

const { outputFiles } = await build({
	entryPoints: [`${import.meta.dirname}/worker.ts`],
	bundle: true,
	write: false,
	format: 'esm',
	target: 'es2024',
	conditions: ['react-server', 'workerd'],
	external: ['cloudflare:*', 'node:*'],
	define: { 'import.meta.env.DEV': 'false', 'process.env.NODE_ENV': '"production"' },
	logLevel: 'error',
	plugins: [
		{
			name: 'client-references',
			setup({ onLoad }) {
				onLoad({ filter: /[\\/]waku[\\/]dist[\\/].*\.js$/ }, async ({ path }) => {
					const code = await readFile(path, 'utf8')
					if (!/^['"]use client['"]/.test(code)) {
						return
					}
					const names = parseSync(path, code).module.staticExports.flatMap(({ entries }) =>
						entries.flatMap(({ exportName }) => exportName.name ?? []),
					)
					return { contents: names.map((name) => `export const ${name} = {}`).join('\n') }
				})
			},
		},
	],
})

const filter = process.argv[2] ?? ''

const miniflare = new Miniflare({
	// The warnings of a full purge budget
	handleStructuredLogs: () => {},
	workers: [
		{
			config: {
				name: 'bench',
				compatibilityDate: '2026-12-01',
				compatibilityFlags: ['nodejs_compat'],
				manifest: {
					mainModule: 'worker.js',
					modulesRoot: import.meta.dirname,
					modules: { 'worker.js': { type: 'esm', contents: outputFiles[0]!.text } },
				},
				env: { BENCH: { type: 'durable-object', worker: 'bench', exportName: 'Bench' } },
				exports: { Bench: { type: 'durable-object', storage: 'sqlite' } },
			},
		},
	],
})

async function call(...body: (string | number)[]) {
	const startedAt = performance.now()
	const response = await miniflare.dispatchFetch('http://bench', {
		method: 'POST',
		body: JSON.stringify(body),
	})
	const result = await response.text()
	if (!response.ok) {
		throw new Error(result)
	}
	return { result, ms: performance.now() - startedAt }
}

const print = (name: string, ms: number, calls: number) =>
	console.log(`${name.padEnd(46)}${((ms * 1000) / calls).toFixed(2).padStart(12)} µs`)

/** The best of five, each of enough calls for the round trip not to count. */
async function measure(name: string, ...body: (string | number)[]) {
	if (!name.includes(filter)) {
		return
	}
	let calls = 100
	while ((await call(...body, calls)).ms < 100) {
		calls *= 2
	}
	let ms = Infinity
	for (let i = 0; i < 5; i++) {
		ms = Math.min(ms, (await call(...body, calls)).ms)
	}
	print(name, ms, calls)
}

try {
	for (const name of JSON.parse((await call('names')).result) as string[]) {
		await measure(name, 'case', name)
	}

	await call('burst', 'idle', 1)
	await call('removals', 'removals', 50_000)
	await call('burst', 'changes', 400)
	for (const state of ['idle', 'removals', 'changes']) {
		for (const tags of [1, 10, 100, 1000]) {
			await measure(`revalidator, ${state}: ${tags} tags`, 'ask', state, tags)
		}
	}
	for (const calls of [100, 1000, 5000]) {
		const name = `revalidator: webhook, of ${calls}`
		if (name.includes(filter)) {
			print(name, (await call('burst', `burst-${calls}`, calls)).ms, calls)
		}
	}
} finally {
	await miniflare.dispose()
}
