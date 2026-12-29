import { preprocessCSS, resolveConfig, type Plugin } from 'vite'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { stet } from '../src/vite.ts'

const plugin = stet({ cssLayers: ['reset', 'ui'] })
	.plugins.flat()
	.find((entry) => (entry as Plugin).name === 'css-layer-order') as Plugin
const transform = plugin.transform as (code: string, id: string) => string | undefined
const ORDER = '@layer reset, ui;\n'

let folder: string
beforeAll(async () => {
	folder = await mkdtemp(join(tmpdir(), 'css-'))
	await writeFile(join(folder, 'base.css'), 'a { color: red }')
})
afterAll(() => rm(folder, { recursive: true }))

describe('the order of CSS layers', () => {
	it.each([
		'@layer ui { a { color: red } }',
		"@import './base.css' layer(reset);",
		"@import url('./base.css') layer;",
	])('is stated before %s', (code) => {
		expect(transform(code, '/x.module.css?used')).toBe(`${ORDER}${code}`)
	})

	it.each([
		['a { color: red }', '/x.css'],
		["@import './layer.css';", '/x.css'],
		['@layer ui {}', '/x.ts'],
	])('leaves %s in %s alone', (code, id) => {
		expect(transform(code, id)).toBeUndefined()
	})

	it('still lets Vite inline a layered import after it', async () => {
		const config = await resolveConfig({ configFile: false, logLevel: 'silent' }, 'build')
		const file = join(folder, 'entry.css')
		const code = transform("@import './base.css' layer(reset);", file)!
		const { code: css } = await preprocessCSS(code, file, config)
		expect(css).toMatch(/^@layer reset, ui;\s*@layer reset\s*\{\s*a \{ color: red \}/)
	})
})
