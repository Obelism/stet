// Applies a plan: installs, writes, builds. Git is only read, to undo with.

import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { lstat, readFile, rm, writeFile } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { promisify } from 'node:util'
import { isLinked, type Found } from './adopt-find.ts'
import { docs, type Note } from './adopt-notes.ts'
import type { Plan, Step } from './adopt-plan.ts'
import { clean, quote } from './adopt-print.ts'

export type Output = { log: (text: string) => void; error: (text: string) => void }

/** Runs a command, showing its output. @returns Its exit code. */
export type Runner = (command: string[], cwd: string) => Promise<number>

const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const

export const run: Runner = ([command, ...args], cwd) =>
	new Promise((resolve) => {
		const child = spawn(command!, args, { cwd, stdio: 'inherit' })
		const forward = (signal: NodeJS.Signals) => child.kill(signal)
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

const git = async (cwd: string, ...args: string[]) =>
	(await promisify(execFile)('git', ['--no-optional-locks', ...args], { cwd, maxBuffer: 1e8 }))
		.stdout

const succeeds = (cwd: string, ...args: string[]) =>
	git(cwd, ...args).then(
		() => true,
		() => false,
	)

/** The app, and what an install changes in its workspace. */
function paths({ workspace }: Found, root: string) {
	const shared = [
		'package.json',
		'pnpm-workspace.yaml',
		'package-lock.json',
		'pnpm-lock.yaml',
		'yarn.lock',
		'bun.lock',
		'bun.lockb',
	]
	return [
		'.',
		...(workspace
			? shared
					.map((file) => posix.join(workspace.path, file))
					.filter((file) => existsSync(join(root, file)))
			: []),
	]
}

/** What changed in the app since the last commit, as paths from the app. */
async function changed(root: string, found: Found) {
	const prefix = (await git(root, 'rev-parse', '--show-prefix')).trim()
	const status = await git(
		root,
		'status',
		'--porcelain',
		// The user's git config may hide them
		'--untracked-files=normal',
		'-z',
		'--no-renames',
		'--',
		...paths(found, root),
	)
	return status
		.split('\0')
		.filter(Boolean)
		.map((entry) => ({
			isNew: entry.startsWith('??'),
			path: posix.relative(`/${prefix}`, `/${entry.slice(3)}`),
		}))
}

const files = (steps: Step[]) => steps.filter((step) => step.type === 'file')
const installs = (steps: Step[]) => steps.filter((step) => step.type === 'run')

// pnpm fails an install over a build script that nobody allowed
async function pnpmBlocks(root: string, { manager, workspace }: Found) {
	if (manager !== 'pnpm') {
		return false
	}
	const folder = join(root, workspace?.path ?? '.')
	const settings = await Promise.all(
		['pnpm-workspace.yaml', 'package.json'].map((file) =>
			readFile(join(folder, file), 'utf8').catch(() => ''),
		),
	)
	return !/dangerouslyAllowAllBuilds|\bworkerd\b/.test(settings.join())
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
		const names = dirty.slice(0, 5).map(({ path }) => path)
		reasons.push(
			`There are uncommitted changes (${names.join(', ')}${dirty.length > 5 ? ', …' : ''}). Commit them first, so that git can undo everything.`,
		)
	}
	if (installs(steps).length && (await pnpmBlocks(root, found))) {
		reasons.push(
			'pnpm would refuse the build scripts of workerd and esbuild. Add `allowBuilds: { esbuild: true, workerd: true }` to pnpm-workspace.yaml and commit it.',
		)
	}
	const written = files(steps).map(({ path, before }) => ({ path, exists: before !== undefined }))
	if (installs(steps).length) {
		if (found.links.has('package.json')) {
			reasons.push('package.json is a symbolic link, so git would not see the install.')
		}
		written.push({ path: 'package.json', exists: true })
	}
	for (const { path, exists } of written) {
		if (exists && !(await succeeds(root, 'ls-files', '--error-unmatch', '--', path))) {
			reasons.push(`${path} is not tracked by git. Commit it first.`)
		} else if (!exists && (await succeeds(root, 'check-ignore', '-q', '--', path))) {
			reasons.push(`git ignores ${path}, which would be created. Change .gitignore first.`)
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
			const command = part.trim().replace(/^(\w+=[\w./:-]* +)+/, '')
			if (/^(waku build|tsc|wrangler types)( [\w./=-]+)*$/.test(command)) {
				return true
			}
			const other = /^(?:(?:npm|pnpm|yarn|bun) run|pnpm|yarn) ([\w:.-]+)$/.exec(command)?.[1]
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
		const now = await readFile(join(root, path), 'utf8').catch(() => undefined)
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
			if (before === undefined && (error as NodeJS.ErrnoException).code === 'EEXIST') {
				if (path === done.at(-1)!.path) {
					continue
				}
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

async function undo(root: string, found: Found, { steps }: Plan) {
	const all = await changed(root, found)
	const of = (isNew: boolean) => all.filter((file) => file.isNew === isNew).map(({ path }) => path)
	const commands = [
		...(of(false).length ? [['git', 'restore', '--staged', '--worktree', '--', ...of(false)]] : []),
		...(installs(steps).length ? [[found.manager, 'install']] : []),
		// After the install, which writes a lockfile where there was none
		...(of(true).length ? [['git', 'clean', '-fd', '--', ...of(true)]] : []),
		// Ignored only until .gitignore is restored
		...(files(steps).some(({ path }) => path === '.gitignore') &&
		existsSync(join(root, '.cloudflare'))
			? [['rm', '-rf', '.cloudflare']]
			: []),
	]
	return commands.length
		? `To undo, in this folder:\n${commands.map((command) => `  ${shown(command)}`).join('\n')}`
		: 'There is nothing to undo.'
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
	const fail = async (message: string) => {
		error(`\n${message}\n${await undo(root, found, plan)}`)
		return stopped ? 130 : 1
	}
	try {
		// Again, as the question may have been open for a while
		const early = (await stale(root, plan.steps)) ?? (await refusals(root, found, plan))[0]
		if (early) {
			error(`\n${early} Nothing was changed. Run this again.`)
			return 1
		}

		for (const command of installs(plan.steps).flatMap((step) => step.commands)) {
			log(`\n$ ${shown(command)}`)
			const code = await run(command, root)
			if (stopped || code) {
				return await fail(
					`${stopped ? 'Stopped during' : 'Failed:'} the install. No file of the plan was written, but package.json, the lockfile and node_modules may have changed.`,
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
			await writeAll(root, await writesOf(root, plan.steps))
		} catch (cause) {
			return await fail(`Writing failed, after the install: ${(cause as Error).message}`)
		}

		const blocking = plan.notes.filter((note) => note.blocks)
		const others = plan.notes.filter((note) => !note.blocks)
		const { command, skipped } = buildCommand(found)
		const only = skipped
			? 'Your `build` script may do more than build, so it is not run here: only `waku build`.'
			: ''
		if (!blocking.length) {
			log(`${only && `\n${only}`}\n$ ${shown(command)}`)
			const code = await run(command, root)
			if (stopped || code) {
				return await fail(
					`${stopped ? 'The build was stopped' : 'The build failed'}. The changes are made and kept. To run it yourself: ${shown(command)}\nIf your app needs variables or other steps before a build, do those first.`,
				)
			}
		} else if (stopped) {
			return await fail('Stopped. The changes are made and kept.')
		}

		const changes = await changed(root, found)
		log(`\nApplied. Changed or new:\n${changes.map(({ path }) => `  ${clean(path)}`).join('\n')}`)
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
		log(`\n${await undo(root, found, plan)}`)
		log(
			`\nNext: ${found.manifest.scripts?.dev ? script('dev') : shown([...EXEC[found.manager], 'waku', 'dev'])}, then deploy, then turn caching on page by page:\n${docs('5-turn-on-one-page-at-a-time')}\nNothing was committed or deployed.`,
		)
		return 0
	} finally {
		SIGNALS.forEach((signal) => process.removeListener(signal, stop))
	}
}
