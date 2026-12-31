// Reads what is in the app. Its code is parsed, never run.

import { existsSync } from 'node:fs'
import { lstat, readdir, readFile, realpath } from 'node:fs/promises'
import { createRequire, findPackageJSON } from 'node:module'
import { basename, dirname, join, posix, relative, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Sources } from './adopt-notes.ts'
import { literal, parseModule, propertyOf, type Parse } from './adopt-source.ts'
import { readWakuConfig, usesStet } from './adopt-waku-config.ts'

export type Manifest = {
	name?: string
	packageManager?: string
	scripts?: Record<string, string>
	dependencies?: Record<string, string>
	devDependencies?: Record<string, string>
	workspaces?: unknown
}

export type Manager = 'npm' | 'pnpm' | 'yarn' | 'bun'

export type File = { path: string; code: string }

export type Found = {
	folder: string
	manifest: Manifest
	manifestCode: string
	manager: Manager
	/** The workspace root, as a path from the app. */
	workspace?: { path: string; catalog: string }
	/** Installed versions, by package. */
	installed: Record<string, string>
	wakuConfig?: File
	srcDir: string
	distDir: string
	adapter?: string
	cloudflare?: File & { kind: 'wrangler' | 'toml' | 'v2' }
	sources: Sources
	/** Files adopt could write that are reached through a symbolic link. */
	links: Set<string>
	/** The files that start with a byte order mark, which is taken off. */
	boms: Set<string>
	/** A local file of the Waku config that uses the Cloudflare plugin. */
	wrapper?: string
	/** `.gitignore` of the app, and whether it or one above lists `.cloudflare`. */
	gitignore?: string
	ignoresCloudflare: boolean
	parse: Parse
}

export const PACKAGES = [
	'@obelism/stet',
	'waku',
	'react',
	'react-dom',
	'react-server-dom-webpack',
	'vite',
	'@cloudflare/vite-plugin',
	'wrangler',
	'cf',
]

const BOM = '\uFEFF'
const read = (path: string) =>
	readFile(path, 'utf8').then(
		(code) => (code.startsWith(BOM) ? code.slice(1) : code),
		() => undefined,
	)

/** Whether the file, or a folder of the app it is in, is a symbolic link. */
export async function isLinked(root: string, path: string) {
	const parts = path.split('/')
	for (let index = 0; index < parts.length; index++) {
		const stats = await lstat(join(root, ...parts.slice(0, index + 1))).catch(() => undefined)
		if (stats?.isSymbolicLink()) {
			return true
		}
	}
	return false
}

function packageFile(name: string, root: string) {
	try {
		return findPackageJSON(name, pathToFileURL(join(root, 'package.json')))
	} catch {
		return
	}
}

/** The app's folder and those above it, up to the one with `.git`. */
function upwards(root: string) {
	const folders = [root]
	let folder = root
	while (!existsSync(join(folder, '.git')) && dirname(folder) !== folder) {
		folder = dirname(folder)
		folders.push(folder)
	}
	return folders
}

const LOCKFILES = {
	'package-lock.json': 'npm',
	'pnpm-lock.yaml': 'pnpm',
	'yarn.lock': 'yarn',
	'bun.lock': 'bun',
	'bun.lockb': 'bun',
} as const

async function setup(root: string, manifest: Manifest) {
	let manager: Manager | undefined
	let workspace: Found['workspace']
	for (const folder of upwards(root)) {
		const code = folder === root ? undefined : await read(join(folder, 'package.json'))
		const own = folder === root ? manifest : code ? (JSON.parse(code) as Manifest) : undefined
		const named = own?.packageManager?.split('@')[0]
		manager ??=
			named === 'npm' || named === 'pnpm' || named === 'yarn' || named === 'bun'
				? named
				: Object.entries(LOCKFILES).find(([file]) => existsSync(join(folder, file)))?.[1]
		const pnpm = await read(join(folder, 'pnpm-workspace.yaml'))
		// A new app has that file for its build scripts alone
		const isPnpm = !!pnpm && /^(packages|catalogs?):/m.test(pnpm)
		if (folder !== root && !workspace && (isPnpm || own?.workspaces)) {
			const path = relative(root, folder).split(sep).join('/')
			workspace = {
				path,
				catalog: `${path}/${isPnpm ? 'pnpm-workspace.yaml' : 'package.json'}`,
			}
		}
	}
	return { manager: manager ?? 'npm', workspace }
}

async function sourcesOf(root: string, srcDir: string) {
	const sources: Sources = new Map()
	const folder = join(root, srcDir)
	const files = await readdir(folder, { recursive: true, withFileTypes: true }).catch(() => [])
	const paths = files
		.filter((entry) => entry.isFile() && /\.(?:[tj]sx?|[mc]js)$/.test(entry.name))
		.map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join('/'))
		.filter((path) => !path.includes('node_modules/'))
		.sort()
	for (const path of paths) {
		sources.set(path, await readFile(join(root, path), 'utf8'))
	}
	return sources
}

/**
 * `parseSync` of the app's installed Vite, which this runs. It is taken from the
 * app, its workspace, or next to its Waku, never from a folder above those.
 */
async function parser(root: string, top: string) {
	const folders = [root]
	while (folders.at(-1) !== top) {
		folders.push(dirname(folders.at(-1)!))
	}
	const places = folders.map((folder) => join(folder, 'node_modules'))
	const waku = places.map((place) => join(place, 'waku')).find((path) => existsSync(path))
	if (waku) {
		const real = await realpath(waku)
		places.push(join(real, 'node_modules'), dirname(real))
	}
	for (const place of places) {
		const file = join(place, 'vite/package.json')
		if (!existsSync(file)) {
			continue
		}
		try {
			const path = createRequire(file).resolve('vite')
			const vite = (await import(pathToFileURL(path).href)) as { parseSync?: Parse }
			if (vite.parseSync) {
				return vite.parseSync
			}
		} catch {
			// Not one that can be used
		}
	}
}

/** The first local file the config imports, however far, that names the plugin. */
async function wrapperOf(root: string, parse: Parse, entry: File) {
	const seen = new Set<string>()
	const queue = [entry]
	for (const { path, code } of queue) {
		for (const statement of parseModule(parse, path, code)?.body ?? []) {
			const from = statement.source?.value as string | undefined
			if (!from?.startsWith('.')) {
				continue
			}
			const base = posix.join(posix.dirname(path), from)
			for (const extension of ['', '.ts', '.tsx', '.js', '.mjs', '/index.ts', '/index.js']) {
				const next = base + extension
				const found = seen.has(next) ? undefined : await read(join(root, next))
				if (found !== undefined) {
					seen.add(next)
					if (found.includes('@cloudflare/vite-plugin')) {
						return next
					}
					queue.push({ path: next, code: found })
					break
				}
			}
		}
	}
}

export async function find(root: string): Promise<Found> {
	const manifestCode = await read(join(root, 'package.json'))
	if (manifestCode === undefined) {
		throw new Error('There is no package.json here. Run this in the folder of your Waku app.')
	}
	let manifest: Manifest
	try {
		manifest = JSON.parse(manifestCode) as Manifest
	} catch {
		throw new Error('package.json is not valid JSON. Fix it, then run this again.')
	}
	if (!manifest.dependencies?.waku && !manifest.devDependencies?.waku) {
		throw new Error(
			'This is no Waku app: package.json does not depend on waku. Run this in the folder of your Waku app, or make a new one with npm create @obelism/stet@latest <name>.',
		)
	}
	const { manager, workspace } = await setup(root, manifest)
	const parse = await parser(root, workspace ? join(root, workspace.path) : root)
	if (!parse || !packageFile('waku', root)) {
		throw new Error(
			`The dependencies are not installed, and the app's files are read with its own Vite. Run ${manager} install, then this again.`,
		)
	}

	const installed: Found['installed'] = {}
	for (const name of PACKAGES) {
		const file = packageFile(name, root)
		if (file) {
			installed[name] = (JSON.parse(await readFile(file, 'utf8')) as { version: string }).version
		}
	}

	const boms = new Set<string>()
	const links = new Set<string>()
	/** A file that adopt may write. */
	const own = async (path: string) => {
		if (await isLinked(root, path)) {
			links.add(path)
		}
		const raw = await readFile(join(root, path), 'utf8').catch(() => undefined)
		if (raw?.startsWith(BOM)) {
			boms.add(path)
		}
		return raw === undefined ? undefined : raw.replace(BOM, '')
	}
	await own('package.json')

	let wakuConfig: File | undefined
	for (const path of ['waku.config.ts', 'waku.config.js']) {
		const code = await own(path)
		if (code !== undefined) {
			wakuConfig = { path, code }
			break
		}
	}
	let srcDir = 'src'
	let distDir = 'dist'
	let adapter: string | undefined
	if (wakuConfig) {
		const config = readWakuConfig(parse, wakuConfig.path, wakuConfig.code)
		if (!config) {
			throw new Error(
				`${wakuConfig.path} has a syntax error, so it can't be read. Fix it, then run this again.`,
			)
		}
		const set = (name: string) => {
			const property = propertyOf(config.object, name)
			const value = property && literal(property.value)
			if (property && typeof value !== 'string' && !usesStet(config)) {
				throw new Error(
					`${wakuConfig.path} computes \`${name}\`, so it can't be told where the app is. Write it as a string, then run this again.`,
				)
			}
			return typeof value === 'string' ? value.replace(/^\.\//, '').replace(/\/$/, '') : undefined
		}
		srcDir = set('srcDir') ?? srcDir
		distDir = set('distDir') ?? distDir
		const named = propertyOf(config.object, 'unstable_adapter')
		adapter = named && String(literal(named.value))
	}

	let cloudflare: Found['cloudflare']
	for (const [path, kind] of [
		['cloudflare.config.ts', 'v2'],
		['wrangler.json', 'wrangler'],
		['wrangler.jsonc', 'wrangler'],
		['wrangler.toml', 'toml'],
	] as const) {
		const code = await own(path)
		if (code !== undefined) {
			cloudflare = { path, kind, code }
			break
		}
	}

	let ignoresCloudflare = false
	for (const folder of upwards(root)) {
		const code = await read(join(folder, '.gitignore'))
		ignoresCloudflare ||= !!code && /^\/?(\*\*\/)?\.cloudflare\/?\s*$/m.test(code)
	}

	await own(posix.join(srcDir, 'stet.ts'))
	// A linked one is not read: it would be shown
	const gitignore = (await isLinked(root, '.gitignore')) ? undefined : await own('.gitignore')
	if (await isLinked(root, '.gitignore')) {
		links.add('.gitignore')
	}

	return {
		links,
		boms,
		wrapper: wakuConfig && (await wrapperOf(root, parse, wakuConfig)),
		folder: basename(root),
		manifest,
		manifestCode,
		manager,
		workspace,
		installed,
		wakuConfig,
		srcDir,
		distDir,
		adapter,
		cloudflare,
		sources: await sourcesOf(root, srcDir),
		gitignore,
		ignoresCloudflare,
		parse,
	}
}
