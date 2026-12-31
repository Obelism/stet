// The guard reads a warning of Waku's, so it is tried against a real render: the
// example app, built with a layout that loads data.
import { execFile } from 'node:child_process'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const example = `${root}apps/example`

let app: string
beforeAll(async () => {
	// Hidden, so it is no workspace
	app = await mkdtemp(`${root}apps/.static-element-`)
	for (const name of ['src', 'package.json', 'tsconfig.json', 'waku.config.ts', 'wrangler.jsonc']) {
		await cp(`${example}/${name}`, `${app}/${name}`, { recursive: true })
	}
})
afterAll(() => rm(app, { recursive: true, force: true }))

async function build(render: 'static' | 'dynamic') {
	const layout = `${app}/src/pages/_layout.tsx`
	const source = await readFile(`${example}/src/pages/_layout.tsx`, 'utf8')
	await writeFile(
		layout,
		source
			.replace("import '../styles.css'", "$&\nimport { getProduct } from '../data/index.ts'")
			.replace('export default function', 'export default async function')
			.replace('return (', "await getProduct({ handle: 'tee' })\n\t$&")
			.replace("render: 'static'", `render: '${render}'`),
	)
	return new Promise<{ failed: boolean; output: string }>((resolve) => {
		execFile(
			`${root}node_modules/.bin/waku`,
			['build'],
			// Vitest's would make it a development build
			{ cwd: app, env: { ...process.env, NODE_ENV: 'production' } },
			(error, stdout, stderr) => resolve({ failed: !!error, output: stdout + stderr }),
		)
	})
}

describe("Waku's static element warning: data in a layout, in a real build", () => {
	it('fails the build when the layout is static', { timeout: 180_000 }, async () => {
		const { failed, output } = await build('static')
		expect(output).toContain('cannot be called in the static element "slot/layout:/"')
		expect(failed).toBe(true)
	})

	it('builds when the layout is dynamic', { timeout: 180_000 }, async () => {
		const { failed, output } = await build('dynamic')
		expect(failed, output).toBe(false)
	})
})
