// Turns what was found into what has to change.

import { posix } from 'node:path'
import {
	changeToml,
	changeWorkerConfig,
	changeWrangler,
	type CloudflareChange,
	type Settings,
} from './adopt-cloudflare.ts'
import type { Found } from './adopt-find.ts'
import {
	docs,
	middlewareNotes,
	ownFile,
	pageNotes,
	serverNotes,
	some,
	workerNotes,
} from './adopt-notes.ts'
import { apply, insertItem, parseJsonc, propertyOf, unwrap } from './adopt-source.ts'
import { changeWakuConfig, readWakuConfig, usesStet } from './adopt-waku-config.ts'
import type { CloudflarePlugin, Versions } from './scaffold.ts'

export type Step =
	| { type: 'run'; title: string; details: string[]; commands: string[][] }
	/** `before` is not there for a new file. */
	| { type: 'file'; title: string; details: string[]; path: string; before?: string; after: string }

export type Plan = {
	/** What was found, a line each. */
	found: string[]
	warnings: string[]
	steps: Step[]
	/** The most important first. */
	notes: string[]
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
				`${name} is "${declared}" here, so its version is set in ${workspace?.catalog ?? 'the workspace root'}: make it ${range} there.`,
			)
			continue
		}
		const isDev = declared ? !manifest.dependencies?.[name] : development.includes(name)
		add[isDev ? 1 : 0].push(`${name}@${range}`)
		details.push(declared ? `${name} ${declared} -> ${range}` : `${name} ${range} (new)`)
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

/** Changes to the deploy script, and what else to look at. */
function scripts(found: Found, setup: CloudflarePlugin) {
	const all = Object.entries(found.manifest.scripts ?? {})
	const notes: string[] = []
	let step: Step | undefined
	const deploy =
		setup === 1 ? 'waku build && wrangler deploy' : 'waku build && cf deploy --prebuilt'
	if (!all.some(([name, script]) => name === 'deploy' || /(wrangler|cf) deploy/.test(script))) {
		const root = parseJsonc(found.parse, found.manifestCode)!
		const existing = unwrap(propertyOf(root, 'scripts')?.value)
		const after = apply(
			found.manifestCode,
			existing
				? insertItem(found.manifestCode, existing, `"deploy": "${deploy}"`)
				: insertItem(found.manifestCode, root, `"scripts": {\n\t"deploy": "${deploy}"\n}`),
		)
		step = {
			type: 'file',
			title: 'Add a deploy script to package.json',
			details: [],
			path: 'package.json',
			before: found.manifestCode,
			after,
		}
	}
	const after = all.filter(([, script]) =>
		/waku build\s*&&(?!\s*(?:wrangler (?:deploy|dev|versions)|cf deploy|vite preview)\b)/.test(
			script,
		),
	)
	if (after.length) {
		notes.push(
			`Scripts that run more after \`waku build\` (${some(after.map(([name]) => name))}): the build writes dist/server and its wrangler.json differently now, so check or drop those steps.`,
		)
	}
	// Those with a config of another Worker are left alone
	const wrangler = all.filter(([, script]) =>
		(script.match(/wrangler (?:deploy|versions upload)[^&|;]*/g) ?? []).some((command) => {
			const config = /(?:--config|-c)[ =](\S+)/.exec(command)?.[1]
			return config ? /^(\.\/)?wrangler\.(jsonc?|toml)$/.test(config) : /--env|-e /.test(command)
		}),
	)
	if (setup === 1 && wrangler.length) {
		notes.push(
			`${some(wrangler.map(([name]) => name))}: deploy what the build wrote, without --config, and build with CLOUDFLARE_ENV=<name> instead of --env.`,
		)
	}
	return { step, notes }
}

function settingsNotes(settings: Settings, setup: CloudflarePlugin) {
	const notes: string[] = []
	const ignored = ['no_bundle', 'rules', 'build'].filter((key) => settings[key] !== undefined)
	if (ignored.length) {
		notes.push(
			`Remove ${ignored.join(', ')} from the Cloudflare config: the build ignores them.${settings.build?.command ? ' Run what build.command did from your package.json scripts.' : ''}`,
		)
	}
	const remote: string[] = []
	const local: string[] = []
	for (const [key, value] of Object.entries<Settings>(settings)) {
		for (const item of Array.isArray(value) ? value : [value]) {
			const name = item?.binding ?? item?.name
			if (key === 'ai' || (item?.remote === true && typeof name === 'string')) {
				remote.push(name ?? key)
			}
		}
	}
	for (const binding of Array.isArray(settings.hyperdrive) ? settings.hyperdrive : []) {
		if (!binding.localConnectionString) {
			local.push(binding.binding)
		}
	}
	if (remote.length) {
		notes.push(
			`${some(remote)} ${remote.length > 1 ? 'are' : 'is'} remote, so the build and \`waku dev\` need a Cloudflare login. Without one, use stet({ remoteBindings: false }).`,
		)
	}
	if (local.length) {
		notes.push(
			`Hyperdrive ${some(local)} needs a database for \`waku dev\` and the build: set localConnectionString, or CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_<binding>.`,
		)
	}
	if (setup === 1 && settings.previews) {
		notes.push(
			'`previews` inherits no bindings, and Stet adds its own at the top level only. If you use previews, repeat `version_metadata` and the two `durable_objects` bindings (RATE_LIMITER, REVALIDATOR) there.',
		)
	}
	if (settings.placement) {
		notes.push(
			`With \`placement\` a cache hit travels to that region too. Remove it, or accept that: ${docs('6-other-settings')}`,
		)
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
	const manual: string[] = []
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
			`Stet works with waku ${waku} only, and this app has ${meant}. The app is moved to exactly that version, and may need changes of its own for it.`,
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
	manual.push(...installs.elsewhere)

	const config = found.wakuConfig
	if (!config) {
		const path = 'waku.config.ts'
		steps.push({ type: 'file', title: `Create ${path}`, details: [], path, after: NEW_WAKU_CONFIG })
	} else {
		const change = changeWakuConfig(parse, config.path, config.code)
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
				manual.push(
					`Check that ${some(change.spreads)} in ${config.path} adds no cloudflare() plugin: stet() already does.`,
				)
			}
		} else if (change.kind === 'manual') {
			manual.push(`Change ${config.path} yourself, as ${change.reason}:\n\n${change.snippet}`)
		}
		if (/process\.env(\.\w+|\[[^\]]+\])\s*(\?\?|\|\|)?=(?!=)/.test(config.code)) {
			manual.push(
				`${config.path} sets process.env. Pages are now built in workerd, which sees that only with CLOUDFLARE_INCLUDE_PROCESS_ENV=true in the build script.`,
			)
		}
		const standIns = [...config.code.matchAll(/\b(\w*(?:cloudflare|binding)\w*)\(/gi)]
			.map(([, name]) => name!)
			.filter((name) => name !== 'cloudflare')
		if (standIns.length) {
			manual.push(
				`${config.path} calls ${some([...new Set(standIns)])}: if that stands in for Cloudflare in \`waku dev\`, remove it, as stet() runs the app in workerd with its bindings.`,
			)
		}
	}
	if (found.adapter && !/adapters\/(cloudflare|default)$/.test(found.adapter)) {
		manual.push(
			"Remove `unstable_adapter` from the Waku config: Stet uses Waku's Cloudflare adapter.",
		)
	}

	let change: CloudflareChange | undefined
	if (cloudflare) {
		change =
			cloudflare.kind === 'v2'
				? changeWorkerConfig(parse, cloudflare.code, dirs)
				: cloudflare.kind === 'toml'
					? changeToml(cloudflare.code, dirs)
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
		manual.push(...change.manual.map((note) => `${cloudflare.path}: ${note}`))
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
		throw new Error(
			`Stet can't work with this app as it is. Change this first, then run it again:\n${[...new Set(conflicts)].map((conflict) => `- ${conflict}`).join('\n')}`,
		)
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
		manual.push(`${stet} is read as Stet's settings. Move yours to another name.`)
	}
	if (setup === 2 && !found.ignoresCloudflare) {
		const before = found.gitignore
		steps.push({
			type: 'file',
			title: `${before === undefined ? 'Create' : 'Change'} .gitignore`,
			details: [],
			path: '.gitignore',
			before,
			after: `${before ?? ''}${before && !before.endsWith('\n') ? '\n' : ''}.cloudflare\n`,
		})
	}

	const nodeImports = !cloudflare && [...sources].filter(([, code]) => /from ['"]node:/.test(code))
	const notes = [
		...manual,
		...worker.notes,
		...serverNotes(parse, sources, srcDir),
		...script.notes,
		...settingsNotes(settings, setup),
		...(nodeImports && nodeImports.length
			? [
					`${some(nodeImports.map(([path]) => path))} import node: modules. Workers need the compatibility flag nodejs_compat for most of them.`,
				]
			: []),
		...middlewareNotes(sources, srcDir),
		...pageNotes(parse, sources, srcDir),
	]

	return {
		found: [
			`Waku ${meant}${meant === current ? '' : ` (installed: ${current})`}, ${found.manager}${found.workspace ? `, workspace at ${found.workspace.path}` : ''}, sources in ${srcDir}/`,
			existing
				? `Cloudflare: ${cloudflare!.path} (Vite plugin ${existing})`
				: `Cloudflare: not set up yet, using Vite plugin ${setup}`,
		],
		warnings,
		steps,
		notes,
	}
}
