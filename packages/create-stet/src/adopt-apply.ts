// Applies a plan: installs, writes, builds.

import { spawn } from 'node:child_process'
import { lstat, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isLinked, type Found } from './adopt-find.ts'
import { docs, type Note } from './adopt-notes.ts'
import type { Plan, Step } from './adopt-plan.ts'
import { clean, quote } from './adopt-print.ts'
import { changed, generated, git, installFiles, read, succeeds, tracker } from './adopt-undo.ts'

export type Output = { log: (text: string) => void; error: (text: string) => void }

/** Runs a command, showing its output. @returns Its exit code. */
export type Runner = (command: string[], cwd: string) => Promise<number>

const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const

/** What npm set for this run, which would change what the install and build in it do. */
const OUTER =
	/^npm_(package_|lifecycle_|config_(dry_run$|prefix$|local_prefix$|global$|location$|workspaces?$|include_workspace_root$|save|package$|package_lock|call$|yes$|omit$|include$|production$|only$))/i

export const nestedEnv = (env: NodeJS.ProcessEnv) =>
	Object.fromEntries(Object.entries(env).filter(([name]) => !OUTER.test(name)))

export const run: Runner = ([command, ...args], cwd) =>
	new Promise((resolve) => {
		const child = spawn(command!, args, { cwd, stdio: 'inherit', env: nestedEnv(process.env) })
		const forward = (signal: NodeJS.Signals) => {
			// A terminal sends Ctrl+C to the child itself
			const terminal = process.stdin.isTTY || process.stdout.isTTY || process.stderr.isTTY
			if (signal !== 'SIGINT' || !terminal) {
				child.kill(signal)
			}
		}
		const done = (code: number) => {
			SIGNALS.forEach((signal) => process.removeListener(signal, forward))
			resolve(code)
		}
		SIGNALS.forEach((signal) => process.on(signal, forward))
		child.on('error', (error) => {
			console.error(error.message)
			done(127)
		})
		child.on('exit', (code) => done(code ?? 1))
	})

const files = (steps: Step[]) => steps.filter((step) => step.type === 'file')
const installs = (steps: Step[]) => steps.filter((step) => step.type === 'run')

/** The dependencies whose build script pnpm would not run. */
async function pnpmBlocks(root: string, { manager, workspace, cloudflare }: Found, steps: Step[]) {
	if (manager !== 'pnpm') {
		return []
	}
	const folder = join(root, workspace?.path ?? '.')
	const settings = (
		await Promise.all(['pnpm-workspace.yaml', 'package.json'].map((file) => read(folder, file)))
	)
		.join('\n')
		.replace(/(^|\s)#.*$/gm, '')
	/** The value of a key, as a list or map in YAML or JSON. */
	const of = (key: string) =>
		new RegExp(
			`${key}["']?[ \\t]*:[ \\t]*(\\{[^}]*\\}|\\[[^\\]]*\\]|(?:\\r?\\n(?:[ \\t]+.*|- .*)?)*)`,
		).exec(settings)?.[1] ?? ''
	const has = (text: string, name: string) => new RegExp(`(?<![\\w-])${name}(?![\\w-])`).test(text)
	// Wrangler brings esbuild
	const wrangler =
		cloudflare?.kind !== 'v2' && !files(steps).some(({ path }) => path === 'cloudflare.config.ts')
	return [...(wrangler ? ['esbuild'] : []), 'workerd'].filter((name) => {
		if (has(of('ignoredBuiltDependencies'), name)) {
			return true
		}
		return !(
			/dangerouslyAllowAllBuilds["']?\s*:\s*true/.test(settings) ||
			new RegExp(`(?<![\\w-])${name}["']?\\s*:\\s*true`).test(of('allowBuilds')) ||
			has(of('onlyBuiltDependencies'), name)
		)
	})
}

/** Why this can't be applied, or git could not undo it all. */
export async function refusals(root: string, found: Found, { steps }: Plan) {
	if (process.platform === 'win32') {
		return ['Windows is not supported yet. Use WSL, or make the changes above by hand.']
	}
	if (!(await succeeds(root, 'rev-parse', '--show-toplevel'))) {
		return [
			'This is not in a git repository. Run git init, and commit, so that git can undo everything.',
		]
	}
	const reasons: string[] = []
	const dirty = await changed(root, found)
	if (dirty.length) {
		const names = dirty.slice(0, 5)
		reasons.push(
			`There are uncommitted changes (${names.join(', ')}${dirty.length > 5 ? ', …' : ''}). Commit them first, so that git can undo everything.`,
		)
	}
	const install = installs(steps).length > 0
	const blocked = install ? await pnpmBlocks(root, found, steps) : []
	if (blocked.length) {
		reasons.push(
			`pnpm would refuse the build scripts of ${blocked.join(' and ')}. Set \`allowBuilds: { ${blocked.map((name) => `${name}: true`).join(', ')} }\` in pnpm-workspace.yaml and commit it.`,
		)
	}
	const tracked = (path: string) =>
		succeeds(root, '--literal-pathspecs', 'ls-files', '--error-unmatch', '--', path)
	/** Every file that may be changed, and whether git has to be able to restore it. */
	const written = files(steps).map(({ path, before }) => ({ path, exists: before !== undefined }))
	if (install) {
		if (found.links.has('package.json')) {
			reasons.push('package.json is a symbolic link, so git would not see the install.')
		}
		for (const path of installFiles(found)) {
			if (await read(root, path).then((code) => code !== undefined)) {
				written.push({ path, exists: true })
			}
		}
	}
	for (const { path, exists } of written) {
		if (exists && !(await tracked(path))) {
			reasons.push(`${path} is not tracked by git. Commit it first.`)
		} else if (!exists && (await succeeds(root, 'check-ignore', '-q', '--', path))) {
			reasons.push(`git ignores ${path}, which would be created. Change .gitignore first.`)
		}
	}
	for (const path of [...written.map(({ path }) => path), generated(found)]) {
		const flags = await git(root, '--literal-pathspecs', 'ls-files', '-v', '--', path)
		if (/^[a-zS] /.test(flags)) {
			reasons.push(
				`git is told to skip changes to ${path} (skip-worktree or assume-unchanged), so it can't undo them. Clear that first: git update-index --no-skip-worktree --no-assume-unchanged ${quote(path)}`,
			)
		}
	}
	return [...new Set(reasons)]
}

/** Whether a script, its hooks and the scripts it runs only build. */
function builds(scripts: Record<string, string>, name: string, seen = new Set<string>()): boolean {
	if (seen.has(name)) {
		return false
	}
	seen.add(name)
	return [`pre${name}`, name, `post${name}`].every((key) => {
		const script = scripts[key]
		if (script === undefined) {
			return key !== name
		}
		return script.split('&&').every((part) => {
			const command = part
				.trim()
				.replace(/^((NODE_ENV|CLOUDFLARE_ENV|CLOUDFLARE_INCLUDE_PROCESS_ENV|CI)=[\w.-]* +)+/, '')
			if (/^(waku build|tsc|wrangler types)( [\w./=-]+)*$/.test(command)) {
				return true
			}
			const other = /^(?:npm|pnpm|yarn|bun) run ([\w:.-]+)$/.exec(command)?.[1]
			return !!other && builds(scripts, other, seen)
		})
	})
}

const EXEC = {
	npm: ['npx', '--no', '--'],
	pnpm: ['pnpm', 'exec'],
	yarn: ['yarn', 'exec'],
	bun: ['bunx', '--no-install'],
}

/** The app's build script, unless that may do more than build. */
export function buildCommand({ manifest, manager }: Found) {
	const scripts = manifest.scripts ?? {}
	const own = builds(scripts, 'build')
	return {
		command: own ? [manager, 'run', 'build'] : [...EXEC[manager], 'waku', 'build'],
		/** A build script that was left alone. */
		skipped: !own && scripts.build !== undefined,
	}
}

const shown = (command: string[]) => command.map(quote).join(' ')

/** Why the files are no longer what the plan was made from. */
async function stale(root: string, steps: Step[]) {
	for (const { path, before } of files(steps)) {
		const now = await read(root, path)
		const exists = await lstat(join(root, path)).then(
			() => true,
			() => false,
		)
		if ((await isLinked(root, path)) || (before === undefined ? exists : now !== before)) {
			return `${path} changed since the plan was made.`
		}
	}
}

type Write = { path: string; before?: string; after: string }

/** All of them, or none as far as that goes. */
async function writeAll(root: string, writes: Write[]) {
	const done: Write[] = []
	try {
		for (const file of writes) {
			done.push(file)
			await writeFile(join(root, file.path), file.after, {
				flag: file.before === undefined ? 'wx' : 'w',
			})
		}
	} catch (error) {
		const left: string[] = []
		for (const { path, before } of done) {
			const target = join(root, path)
			// Someone else's file, which appeared just now
			if ((error as NodeJS.ErrnoException).code === 'EEXIST' && path === done.at(-1)!.path) {
				continue
			}
			try {
				if (before === undefined) {
					await rm(target, { force: true })
				} else if ((await readFile(target, 'utf8')) !== before) {
					await writeFile(target, before)
				}
			} catch {
				left.push(path)
			}
		}
		const restored = left.length
			? `These could not be put back: ${left.join(', ')}.`
			: 'The files are as they were.'
		throw new Error(`${(error as Error).message}. ${restored}`, { cause: error })
	}
}

/** The file steps, with those the install touched made again. */
async function writesOf(root: string, steps: Step[]) {
	const writes: Write[] = []
	for (const step of files(steps)) {
		if (!step.redo) {
			writes.push(step)
			continue
		}
		const before = await readFile(join(root, step.path), 'utf8')
		const after = step.redo(before)
		if (after === undefined) {
			throw new Error(`${step.path} changed in a way that can't be edited. Nothing was written.`)
		}
		writes.push({ path: step.path, before, after })
	}
	return writes
}

const list = (notes: Note[]) => notes.map(({ text }) => `- ${clean(text)}`).join('\n')

export async function apply(
	root: string,
	found: Found,
	plan: Plan,
	{ run, log, error }: Output & { run: Runner },
) {
	let stopped = false
	const stop = () => {
		stopped = true
	}
	SIGNALS.forEach((signal) => process.on(signal, stop))
	const before = await read(root, 'package.json')
	const changes = await tracker(root, found, plan.steps)
	const fail = async (message: string) => {
		error(`\n${message}\n${(await changes.undo()).text}`)
		return stopped ? 130 : 1
	}
	const nothing = (why: string) => {
		error(`\n${why} Nothing was changed. Run this again.`)
		return 1
	}
	try {
		// Again, as the question may have been open for a while
		const early = (await stale(root, plan.steps)) ?? (await refusals(root, found, plan))[0]
		if (early) {
			return nothing(early)
		}

		const commands = installs(plan.steps).flatMap((step) => step.commands)
		if (stopped) {
			nothing('Stopped.')
			return 130
		}
		for (const command of commands) {
			log(`\n$ ${shown(command)}`)
			const code = await run(command, root)
			if (stopped || code) {
				await changes.installed()
				return await fail(
					`${stopped ? 'Stopped during' : 'Failed:'} the install. No file of the plan was written, but package.json, the lockfile and node_modules may have changed.`,
				)
			}
		}

		if (commands.length) {
			await changes.installed()
			const manifest = await read(root, 'package.json')
			const adds = commands.some((command) =>
				command.some((part) => part.startsWith('@obelism/stet@')),
			)
			if (manifest === before || (adds && !manifest?.includes('"@obelism/stet"'))) {
				return await fail(
					'The install left package.json without what it had to add, so no file was written. Is dry-run set in an .npmrc?',
				)
			}
		}

		try {
			const late = await stale(
				root,
				files(plan.steps).filter((step) => !step.redo),
			)
			if (late) {
				return await fail(`${late} The dependencies are installed, but no file was written.`)
			}
			const writes = await writesOf(root, plan.steps)
			for (const { path, before } of writes) {
				changes.editing(path, before!)
			}
			if (stopped) {
				return await fail('Stopped. The dependencies are installed, but no file was written.')
			}
			await writeAll(root, writes)
			writes.forEach(({ path, after }) => changes.wrote(path, after))
		} catch (cause) {
			return await fail(`Writing failed, after the install: ${(cause as Error).message}`)
		}

		const blocking = plan.notes.filter((note) => note.blocks)
		const others = plan.notes.filter((note) => !note.blocks)
		const { command, skipped } = buildCommand(found)
		const only = skipped
			? 'Your `build` script may do more than build, so it is not run here: only `waku build`.'
			: ''
		if (stopped) {
			return await fail('Stopped. The changes are made and kept.')
		}
		if (!blocking.length) {
			log(`${only && `\n${only}`}\n$ ${shown(command)}`)
			const code = await run(command, root)
			await changes.built()
			if (stopped || code) {
				return await fail(
					`${stopped ? 'The build was stopped' : 'The build failed'}. The changes are made and kept. To run it yourself: ${shown(command)}\nIf your app needs variables or other steps before a build, do those first.`,
				)
			}
		}

		const { text, changed: mine } = await changes.undo()
		log(`\nApplied. Changed or new:\n${mine.map((path) => `  ${clean(path)}`).join('\n')}`)
		if (blocking.length) {
			log(
				`\nNot built yet. First (code to copy is in the plan above):\n${list(blocking)}\nThen build with: ${shown(command)}`,
			)
		}
		if (only) {
			log(`\n${only}`)
		}
		if (others.length) {
			log(`\nStill for you to look at:\n${list(others)}`)
		}
		const script = (name: string) => `${found.manager} run ${name}`
		log(`\n${text}`)
		log(
			`\nNext: ${found.manifest.scripts?.dev ? script('dev') : shown([...EXEC[found.manager], 'waku', 'dev'])}, then deploy, then turn caching on page by page:\n${docs('5-turn-on-one-page-at-a-time')}\nNothing was committed or deployed.`,
		)
		return 0
	} finally {
		SIGNALS.forEach((signal) => process.removeListener(signal, stop))
	}
}
