import { readdir, readFile } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import type { Plugin } from 'vite'
import { readPageConfig } from './page-config.ts'
import type { PagePolicy } from './routes.ts'
import { checkStatic, staticError } from './static-check.ts'

const ID = 'virtual:stet/pages'
const RESOLVED = `\0${ID}`
// What Waku takes for a page
const SOURCE = /\.(?:[tj]sx?|[mc]js)$/
const PAGES = '/pages/**/*.*'

/** The routes of the app and the `pageCache` of its pages, for `createWorker`. */
export async function scanPages(root: string, srcDir: string, isStatic = false) {
	const folder = join(root, srcDir, 'pages')
	const files = (await readdir(folder, { recursive: true }))
		.filter((file) => SOURCE.test(file))
		.map((file) => `./pages/${file.split(sep).join('/')}`)
		.sort()
	const declared: Record<string, PagePolicy> = {}
	const warnings: string[] = []
	const codes = await Promise.all(files.map((file) => readFile(join(root, srcDir, file), 'utf8')))
	for (const [i, file] of files.entries()) {
		const config = readPageConfig(file, `${srcDir}/${file.slice(2)}`, codes[i]!)
		warnings.push(...config.warnings)
		if (config.policy) {
			declared[file] = config.policy
		}
	}
	const module = `export const isStatic = ${isStatic}\nexport const srcDir = ${JSON.stringify(srcDir)}\nexport const files = ${JSON.stringify(files)}\nexport const declared = ${JSON.stringify(declared)}\n`
	return { module, warnings }
}

/** The part of Vite's config, resolved or not, that names Waku's `srcDir`. */
export type ScannedConfig = {
	environments?: Record<
		string,
		{ optimizeDeps?: { entries?: string | string[] | undefined } | undefined }
	>
}

/** Waku's `srcDir` is not passed on, but is part of what it asks Vite to scan. */
export function wakuSrcDir(config: ScannedConfig) {
	const entries = [config.environments?.client?.optimizeDeps?.entries ?? []].flat()
	const pages = entries.find((entry) => entry.endsWith(PAGES))
	if (!pages) {
		throw new Error('[stet] Waku did not say where its pages are. Is this its version 1.0.0-rc.8?')
	}
	return pages.slice(0, -PAGES.length)
}

export function pagesPlugin({ isStatic = false } = {}): Plugin {
	let root = ''
	let srcDir = ''
	let building = false
	/** What the app was last given. Empty after an error, so any change retries. */
	let loaded = ''
	let loads = 0

	return {
		name: 'stet:pages',
		configResolved(config) {
			root = config.root
			srcDir = wakuSrcDir(config)
			building = config.command === 'build'
		},
		async buildStart() {
			if (isStatic && building) {
				const problems = await checkStatic(root, srcDir)
				if (problems.length) {
					this.error(staticError(problems))
				}
			}
		},
		resolveId(id) {
			return id === ID ? RESOLVED : undefined
		},
		async load(id) {
			if (id !== RESOLVED) {
				return
			}
			loaded = ''
			const turn = ++loads
			const { module, warnings } = await scanPages(root, srcDir, isStatic)
			for (const warning of warnings) {
				this.warn(warning)
			}
			// An older load that finishes late is not what Vite keeps
			if (turn === loads) {
				loaded = module
			}
			return module
		},
		// Only a change to the routes or a policy reloads the Worker: other edits to
		// a page stay hot updates
		async hotUpdate({ file, modules }) {
			const path = relative(join(root, srcDir, 'pages'), file)
			if (path.startsWith('..') || !SOURCE.test(path)) {
				return
			}
			const virtual = this.environment.moduleGraph.getModuleById(RESOLVED)
			if (!virtual) {
				return
			}
			const next = await scanPages(root, srcDir, isStatic).then(
				({ module }) => module,
				() => '',
			)
			if (next && next === loaded) {
				return
			}
			this.environment.moduleGraph.invalidateModule(virtual)
			return [...modules, virtual]
		},
	}
}
