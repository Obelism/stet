// `static: true` builds a Worker without a cache, so nothing may need one.
import { readdir, readFile } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { parse, stetOptions } from './app-facts.ts'
import { findDataFiles, usesDefineData } from './data-files.ts'
import { exportsLines, workerExportsLines } from './lifecycle.ts'
import { pluginMajor } from './plugin-version.ts'
import { readPageFacts } from './page-config.ts'
import { readRouteFile } from './routes.ts'

const SOURCE = /\.(?:[tj]sx?|[mc]js)$/
const extensionless = (file: string) => file.replace(/\.\w+$/, '').replace(/\/index$/, '')

/** What stops an app from being static, a message per file. */
export async function checkStatic(root: string, srcDir: string) {
	const source = join(root, srcDir)
	const data = new Set(
		(await findDataFiles(source)).map((file) => extensionless(join(source, file))),
	)
	const problems: string[] = []
	const name = (file: string) => relative(root, file).split(sep).join('/')

	for (const found of await readdir(source, { recursive: true })) {
		const file = found.split(sep).join('/')
		if (!SOURCE.test(file) || file.endsWith('.d.ts')) {
			continue
		}
		const path = join(source, file)
		const code = await readFile(path, 'utf8')
		if (file.startsWith('pages/')) {
			const { kind } = readRouteFile(`./${file}`)
			if (kind !== 'ignored') {
				const { render, pageCache } = readPageFacts(path, code)
				if (pageCache) {
					problems.push(`${name(path)} exports a \`pageCache\``)
				}
				// fsRouter renders an API route per request unless it says otherwise
				const actual = render === 'default' ? (kind === 'api' ? 'dynamic' : 'static') : render
				if (actual === 'dynamic') {
					problems.push(
						`${name(path)} is rendered per request. Give it \`getConfig\` returning \`{ render: 'static' }\``,
					)
				} else if (!actual) {
					problems.push(
						`${name(path)} has a \`getConfig\` that can't be read. Return the object straight: \`return { render: 'static' }\``,
					)
				}
			}
		}
		if (/['"]use server['"]/.test(code) && (usesDefineData(file, code) || imports(path, code))) {
			problems.push(`${name(path)} is a server action that reads data, when a request comes in`)
		}
	}

	const options = stetOptions(source)
	if (options.keys.has('pages')) {
		problems.push(`${name(options.file!)} sets \`pages\`, which are cache policies`)
	}
	return problems.sort()

	function imports(path: string, code: string) {
		return parse(path, code).module.staticImports.some(({ moduleRequest }) => {
			const { value } = moduleRequest
			return value.startsWith('.') && data.has(extensionless(resolve(dirname(path), value)))
		})
	}
}

export function staticError(problems: string[]) {
	const needed =
		pluginMajor() === 2
			? `"worker" in cloudflare.config.ts also needs:\n\n${workerExportsLines()}\n(An app that has these Durable Objects already, in "exports", needs nothing.)`
			: `the Wrangler config also needs:\n\n${exportsLines()}\n(An app that has these Durable Objects already, in "exports" or "migrations", needs nothing.)`
	return `stet({ static: true }) has no cache, so every page has to be static:\n\n${problems
		.map((problem) => `- ${problem}`)
		.join('\n')}\n\nFix these, or remove \`static: true\`. Without it ${needed}`
}
