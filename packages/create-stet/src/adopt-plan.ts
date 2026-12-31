// Turns what was found into what has to change.

import { posix } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import {
	changeWorkerConfig,
	changeWrangler,
	tomlChange,
	type CloudflareChange,
	type Settings,
} from './adopt-cloudflare.ts'
import type { Found } from './adopt-find.ts'
import {
	cachingNote,
	docs,
	middlewareNotes,
	ownFile,
	serverNotes,
	some,
	workerNotes,
	type Note,
} from './adopt-notes.ts'
import { apply, insertItem, literal, parseJsonc, propertyOf, unwrap } from './adopt-source.ts'
import { changeWakuConfig, readWakuConfig, usesStet } from './adopt-waku-config.ts'
import type { CloudflarePlugin, Versions } from './scaffold.ts'

export type Step =
	| { type: 'run'; title: string; details: string[]; commands: string[][] }
	/** `before` is not there for a new file. */
	| {
			type: 'file'
			title: string
			details: string[]
			path: string
			before?: string
			after: string
			/** For a file the install writes too: the change, made to what it is then. */
			redo?: (code: string) => string | undefined
	  }

export type Plan = {
	/** What was found, a line each. */
	found: string[]
	warnings: string[]
	steps: Step[]
	/** The most important first. */
	notes: Note[]
}

/** Why there is no plan. */
export class Refusal extends Error {
	readonly reasons: string[]

	constructor(reasons: string[]) {
		super(
			`Stet can't work with this app as it is. Change this first, then run it again:\n${reasons.map((reason) => `- ${reason}`).join('\n')}`,
		)
		this.reasons = reasons
	}
}

/** The files of a new app that an existing one can lack. */
export type Templates = Record<CloudflarePlugin, string>

export type Options = {
	cloudflare?: CloudflarePlugin
	versions: Record<CloudflarePlugin, Versions>
	templates: Templates
}

/** The setup the app has, which `--cloudflare` can't change. */
export const setupOf = (found: Found): CloudflarePlugin | undefined =>
	found.cloudflare && (found.cloudflare.kind === 'v2' ? 2 : 1)

export const onStet = (found: Found) => {
	const { wakuConfig, parse } = found
	const config = wakuConfig && readWakuConfig(parse, wakuConfig.path, wakuConfig.code)
	return !!config && usesStet(config)
}

const numbers = (version: string) =>
	(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(version)?.slice(1) ?? []).map((part) => Number(part ?? 0))

/** For the ranges that versions.json has: `^`, `~` and exact. */
export function satisfies(version: string, range: string) {
	const operator = /^[~^]/.exec(range)?.[0]
	if (!operator) {
		return version === range
	}
	const [major, minor, patch] = numbers(range.slice(1))
	const [a, b, c] = numbers(version)
	return (
		!version.includes('-') &&
		a === major &&
		(operator === '~' || major === 0
			? b === minor && c! >= patch!
			: b! > minor! || (b === minor && c! >= patch!))
	)
}

const ADD = {
	npm: { add: ['npm', 'i'], dev: '-D', exact: '--save-exact' },
	pnpm: { add: ['pnpm', 'add'], dev: '-D', exact: '--save-exact' },
	yarn: { add: ['yarn', 'add'], dev: '-D', exact: '--exact' },
	bun: { add: ['bun', 'add'], dev: '-d', exact: '--exact' },
}

/** A declared version as shown: an address may carry a password. */
const version = (declared: string) =>
	/^((catalog|workspace|npm):)?[\w@./^~>=<*| +-]*$/.test(declared) ? declared : '…'

function dependencies(found: Found, setup: CloudflarePlugin, versions: Versions) {
	const { manifest, installed, manager, workspace } = found
	const needed = { ...versions.dependencies, ...versions.devDependencies }
	const development = ['@cloudflare/vite-plugin', 'vite', setup === 1 ? 'wrangler' : 'cf']
	const add: [string[], string[]] = [[], []]
	const details: string[] = []
	const elsewhere: string[] = []
	for (const name of [
		'@obelism/stet',
		'waku',
		'react',
		'react-dom',
		'react-server-dom-webpack',
		...development,
	]) {
		const range = needed[name]!
		const declared = manifest.dependencies?.[name] ?? manifest.devDependencies?.[name]
		const shared = !!declared && /^(catalog|workspace):/.test(declared)
		const lowest = declared?.replace(/^[\^~>=v ]+/, '')
		// Waku has to be declared as that one version
		const fits =
			!!declared &&
			(name === 'waku' && !shared
				? declared === range
				: // Either will do: what is installed may be behind what is declared
					(!shared && satisfies(lowest!, range)) || satisfies(installed[name] ?? '', range))
		if (fits) {
			continue
		}
		if (shared) {
			elsewhere.push(
				`${name} is "${version(declared)}" here, so its version is set in ${workspace?.catalog ?? 'the workspace root'}: make it ${range} there.`,
			)
			continue
		}
		const isDev = declared ? !manifest.dependencies?.[name] : development.includes(name)
		add[isDev ? 1 : 0].push(`${name}@${range}`)
		details.push(declared ? `${name} ${version(declared)} -> ${range}` : `${name} ${range} (new)`)
	}
	const { add: command, dev, exact } = ADD[manager]
	const commands = [
		...(add[0].length ? [[...command, ...add[0]]] : []),
		...(add[1].length ? [[...command, dev, ...add[1]]] : []),
	]
	// Saved with a `^` otherwise. On its own, as the flag would pin the ranges too
	const waku = add.flat().find((spec) => spec.startsWith('waku@'))
	if (waku) {
		commands.push([...command, exact, ...(add[1].includes(waku) ? [dev] : []), waku])
	}
	const step: Step | undefined = commands.length
		? {
				type: 'run',
				title: `Install dependencies${workspace ? ' (in this folder)' : ''}`,
				details,
				commands,
			}
		: undefined
	return { step, elsewhere }
}

/** A Worker name from the package's, or else the folder's. */
export function workerName(manifest: { name?: string }, folder: string) {
	const valid = (name: string) =>
		name
			.replace(/^@[^/]*\//, '')
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, '-')
			.slice(0, 63)
			.replace(/^-+|-+$/g, '')
	return valid(manifest.name ?? '') || valid(folder) || 'my-app'
}

const stetTs = `import { defineStet } from '@obelism/stet'

// Every page renders for each request until you turn caching on, page by page:
// ${docs('4-start-with-everything-bypassed')}
export default defineStet({
	bypass: () => true,
})
`

const NEW_WAKU_CONFIG = `import { stet } from '@obelism/stet/vite'
import { defineConfig } from 'waku/config'

export default defineConfig({ vite: stet() })
`

/** The deploy script, when there is none, and what else to look at. */
function scripts(found: Found, setup: CloudflarePlugin) {
	const all = Object.entries(found.manifest.scripts ?? {})
	const notes: Note[] = []
	let step: Step | undefined
	const deploy =
		setup === 1 ? 'waku build && wrangler deploy' : 'waku build && cf deploy --prebuilt'
	if (!all.some(([name, script]) => name === 'deploy' || /(wrangler|cf) deploy/.test(script))) {
		const after = withDeploy(found, deploy)
		if (after === undefined) {
			notes.push({
				text: 'package.json: add a script to deploy with:',
				block: `"deploy": "${deploy}"`,
			})
		} else {
			step = {
				type: 'file',
				title: 'Add a deploy script to package.json',
				details: [],
				path: 'package.json',
				before: found.manifestCode,
				after,
				redo: (code) => {
					const bom = code.startsWith('\uFEFF') ? '\uFEFF' : ''
					const manifestCode = code.slice(bom.length)
					const again = withDeploy({ ...found, manifestCode }, deploy)
					return again && bom + again
				},
			}
		}
	}
	const more = all.filter(([, script]) =>
		/waku build\s*&&(?!\s*(?:wrangler (?:deploy|dev|versions)|cf deploy|vite preview)\b)/.test(
			script,
		),
	)
	if (more.length) {
		notes.push({
			text: `Scripts that run more after \`waku build\` (${some(more.map(([name]) => name))}): the build writes dist/server and its wrangler.json differently now, so check or drop those steps.`,
		})
	}
	return { step, notes }
}

/** package.json with a deploy script, checked to hold nothing else that is new. */
function withDeploy({ parse, manifestCode }: Found, deploy: string) {
	try {
		const { node, comments } = parseJsonc(parse, manifestCode)!
		const existing = unwrap(propertyOf(node, 'scripts')?.value)
		if (propertyOf(existing, 'deploy')) {
			return
		}
		const after = apply(
			manifestCode,
			existing
				? insertItem(manifestCode, comments, existing, `"deploy": "${deploy}"`)
				: insertItem(manifestCode, comments, node, `"scripts": {\n\t"deploy": "${deploy}"\n}`),
		)
		const expected = literal(node) as { scripts?: Record<string, string> }
		expected.scripts = { ...expected.scripts, deploy }
		return isDeepStrictEqual(JSON.parse(after), expected) ? after : undefined
	} catch {
		return
	}
}

function settingsNotes(settings: Settings) {
	const notes: Note[] = []
	const ignored = ['no_bundle', 'rules', 'build'].filter((key) => settings[key] !== undefined)
	if (ignored.length) {
		notes.push({
			text: `Remove ${ignored.join(', ')} from the Cloudflare config: the build ignores them.${settings.build?.command ? ' Run what build.command did from your package.json scripts.' : ''}`,
		})
	}
	const remote: string[] = []
	for (const [key, value] of Object.entries<Settings>(settings)) {
		for (const item of Array.isArray(value) ? value : [value]) {
			const name = item?.binding ?? item?.name
			if (key === 'ai' || (item?.remote === true && typeof name === 'string')) {
				remote.push(name ?? key)
			}
		}
	}
	if (remote.length) {
		notes.push({
			text: `${some(remote)} ${remote.length > 1 ? 'are' : 'is'} remote, so the build and \`waku dev\` need a Cloudflare login. Without one, use stet({ remoteBindings: false }).`,
		})
	}
	const local = (Array.isArray(settings.hyperdrive) ? settings.hyperdrive : [])
		.filter((binding) => !binding.localConnectionString)
		.map((binding) => String(binding.binding))
	if (local.length) {
		notes.push({
			text: `Hyperdrive ${some(local)} needs a database for \`waku dev\` and the build: set localConnectionString, or CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_<binding>.`,
		})
	}
	if (settings.placement) {
		notes.push({
			text: `With \`placement\` a cache hit travels to that region too. Remove it, or accept that: ${docs('6-other-settings')}`,
		})
	}
	return notes
}

export function plan(found: Found, options: Options): Plan {
	const existing = setupOf(found)
	const setup = existing ?? options.cloudflare ?? 1
	const { parse, srcDir, distDir, sources, cloudflare } = found
	const dirs = { srcDir, distDir }
	const versions = options.versions[setup]
	const steps: Step[] = []
	const manual: Note[] = []
	const conflicts: string[] = []

	const installedPlugin = found.installed['@cloudflare/vite-plugin']
	if (existing === 1 && installedPlugin && numbers(installedPlugin)[0] === 2) {
		throw new Error(
			`@cloudflare/vite-plugin 2 does not read ${cloudflare!.path}. Install @cloudflare/vite-plugin@^1 to keep it, or move to cloudflare.config.ts: ${docs('version-2-of-the-cloudflare-vite-plugin-experimental')}`,
		)
	}

	const warnings: string[] = []
	const waku = versions.dependencies.waku!
	const current = found.installed.waku!
	const declared = found.manifest.dependencies?.waku ?? found.manifest.devDependencies?.waku
	const meant = !declared || /^(catalog|workspace):/.test(declared) ? current : declared
	if (meant !== waku) {
		warnings.push(
			`Stet works with waku ${waku} only, and this app has ${version(meant)}. The app is moved to exactly that version, and may need changes of its own for it.`,
		)
	}

	const script = scripts(found, setup)
	if (script.step) {
		steps.push(script.step)
	}
	const installs = dependencies(found, setup, versions)
	if (installs.step) {
		steps.push(installs.step)
	}
	manual.push(...installs.elsewhere.map((text) => ({ text, blocks: true as const })))

	const config = found.wakuConfig
	if (!config) {
		const path = 'waku.config.ts'
		steps.push({ type: 'file', title: `Create ${path}`, details: [], path, after: NEW_WAKU_CONFIG })
	} else {
		const change = changeWakuConfig(parse, config.path, config.code, found.wrapper)
		if (change.kind === 'edit') {
			steps.push({
				type: 'file',
				title: `Change ${config.path}`,
				details: ['stet() brings the Cloudflare Vite plugin'],
				path: config.path,
				before: config.code,
				after: change.code,
			})
			if (change.spreads.length) {
				manual.push({
					text: `Check that ${some(change.spreads)} in ${config.path} adds no cloudflare() plugin: stet() already does.`,
				})
			}
		} else if (change.kind === 'manual') {
			manual.push({
				blocks: true,
				text: `Change ${config.path} yourself, as ${change.reason}. Strings are shown as …, keep yours:`,
				block: change.snippet,
			})
		}
		if (/process\.env(\.\w+|\[[^\]]+\])\s*(\?\?|\|\|)?=(?!=)/.test(config.code)) {
			manual.push({
				text: `${config.path} sets process.env, which pages built ahead don't see, as they render in workerd. Add CLOUDFLARE_INCLUDE_PROCESS_ENV=true to the build.`,
			})
		}
	}

	let change: CloudflareChange | undefined
	if (cloudflare) {
		change =
			cloudflare.kind === 'v2'
				? changeWorkerConfig(parse, cloudflare.code, dirs)
				: cloudflare.kind === 'toml'
					? tomlChange(cloudflare.path)
					: changeWrangler(parse, cloudflare.path, cloudflare.code, dirs)
		if (!change) {
			throw new Error(`${cloudflare.path} can't be read. Fix it, then run this again.`)
		}
		conflicts.push(...change.conflicts)
		if (change.code !== undefined) {
			steps.push({
				type: 'file',
				title: `Change ${cloudflare.path}`,
				details: change.changes,
				path: cloudflare.path,
				before: cloudflare.code,
				after: change.code,
			})
		}
		manual.push(...change.notes)
	} else {
		const path = setup === 2 ? 'cloudflare.config.ts' : 'wrangler.jsonc'
		const name = workerName(found.manifest, found.folder)
		steps.push({
			type: 'file',
			title: `Create ${path}`,
			details: [`the Worker is called ${name}`],
			path,
			after: options.templates[setup].replaceAll('{{name}}', name),
		})
	}
	const settings = change?.settings ?? {}

	const worker = workerNotes(parse, sources, dirs, settings)
	conflicts.push(...worker.conflicts)
	if (conflicts.length) {
		throw new Refusal([...new Set(conflicts)])
	}

	const stet = ownFile(sources, srcDir, 'stet')
	if (!stet) {
		const path = posix.join(srcDir, 'stet.ts')
		steps.push({
			type: 'file',
			title: `Create ${path}`,
			details: ['nothing is cached until you say so'],
			path,
			after: stetTs,
		})
	} else if (!sources.get(stet)!.includes('@obelism/stet')) {
		manual.push({
			text: `${stet} is read as Stet's settings. Move yours to another name.`,
			blocks: true,
		})
	}
	if (setup === 2 && !found.ignoresCloudflare) {
		const before = found.gitignore
		const eol = before?.includes('\r\n') ? '\r\n' : '\n'
		steps.push({
			type: 'file',
			title: `${before === undefined ? 'Create' : 'Change'} .gitignore`,
			details: [],
			path: '.gitignore',
			before,
			after: `${before ?? ''}${before && !before.endsWith('\n') ? eol : ''}.cloudflare${eol}`,
		})
	}

	const notes = [
		...manual,
		...worker.notes,
		...serverNotes(parse, sources, srcDir),
		...script.notes,
		...settingsNotes(settings),
		...middlewareNotes(sources, srcDir),
		cachingNote(sources, srcDir),
	]

	// Writing through a link would change a file that may not be the app's
	const writable = steps.filter((step) => {
		if (step.type !== 'file' || !found.links.has(step.path)) {
			return true
		}
		notes.unshift({
			...(!['package.json', '.gitignore'].includes(step.path) && { blocks: true }),
			text: `${step.path} is a symbolic link, or in a linked folder, so it is left alone. Make this change where it points: ${step.title.toLowerCase()}.`,
		})
		return false
	})
	for (const step of writable) {
		// Kept at the start of the files that had one
		if (step.type === 'file' && found.boms.has(step.path)) {
			step.before = `\uFEFF${step.before}`
			step.after = `\uFEFF${step.after}`
		}
	}

	return {
		found: [
			`Waku ${version(meant)}${meant === current ? '' : ` (installed: ${current})`}, ${found.manager}${found.workspace ? `, workspace at ${found.workspace.path}` : ''}, sources in ${srcDir}/`,
			existing
				? `Cloudflare: ${cloudflare!.path} (Vite plugin ${existing})`
				: `Cloudflare: not set up yet, using Vite plugin ${setup}`,
		],
		warnings,
		steps: writable,
		notes,
	}
}
