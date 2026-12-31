// Reads what is in the app. Its code is parsed, never run.

import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { createRequire, findPackageJSON } from 'node:module'
import { basename, dirname, join, relative, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Sources } from './adopt-notes.ts'
import { literal, propertyOf, type Parse } from './adopt-source.ts'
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

const read = (path: string) => readFile(path, 'utf8').catch(() => undefined)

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

/** `parseSync` of the Vite that the app, or else its Waku, resolves. */
async function parser(root: string) {
	const waku = packageFile('waku', root)
	for (const from of [join(root, 'package.json'), waku]) {
		if (!from) {
			continue
		}
		try {
			const path = createRequire(from).resolve('vite')
			const vite = (await import(pathToFileURL(path).href)) as { parseSync?: Parse }
			if (vite.parseSync) {
				return vite.parseSync
			}
		} catch {
			// Not there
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
	const parse = await parser(root)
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

	let wakuConfig: File | undefined
	for (const path of ['waku.config.ts', 'waku.config.js']) {
		const code = await read(join(root, path))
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
		const code = await read(join(root, path))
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

	return {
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
		gitignore: await read(join(root, '.gitignore')),
		ignoresCloudflare,
		parse,
	}
}
