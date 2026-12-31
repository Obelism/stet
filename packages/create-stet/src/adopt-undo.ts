// What this run changed, and the commands that undo only that. Git is only read.

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { isDeepStrictEqual, promisify } from 'node:util'
import type { Found, Manifest } from './adopt-find.ts'
import type { Step } from './adopt-plan.ts'
import { clean, quote } from './adopt-print.ts'

export const git = async (cwd: string, ...args: string[]) =>
	(await promisify(execFile)('git', ['--no-optional-locks', ...args], { cwd, maxBuffer: 1e8 }))
		.stdout

export const succeeds = (cwd: string, ...args: string[]) =>
	git(cwd, ...args).then(
		() => true,
		() => false,
	)

const LOCKFILES = {
	npm: ['package-lock.json', 'npm-shrinkwrap.json'],
	pnpm: ['pnpm-lock.yaml', 'pnpm-workspace.yaml'],
	yarn: ['yarn.lock'],
	bun: ['bun.lock', 'bun.lockb'],
}

/** What an install writes, as paths from the app. */
export function installFiles({ manager, workspace }: Found) {
	const folder = workspace?.path ?? '.'
	return ['package.json', ...LOCKFILES[manager].map((file) => posix.join(folder, file))]
}

/** Waku writes it in every build. */
export const generated = ({ srcDir }: Found) => posix.join(srcDir, 'pages.gen.ts')

/** What differs from the last commit, in the app and what it shares with its workspace. */
export async function changed(root: string, found: Found) {
	const prefix = (await git(root, 'rev-parse', '--show-prefix')).trim()
	const shared = found.workspace
		? installFiles(found)
				.slice(1)
				.concat(posix.join(found.workspace.path, 'package.json'))
				.filter((file) => existsSync(join(root, file)))
		: []
	const status = await git(
		root,
		'--literal-pathspecs',
		'status',
		'--porcelain',
		// The user's git config may hide them
		'--untracked-files=normal',
		'-z',
		'--no-renames',
		'--',
		'.',
		...shared,
	)
	return status
		.split('\0')
		.filter(Boolean)
		.map((entry) => posix.relative(`/${prefix}`, `/${entry.slice(3)}`))
}

export const read = (root: string, path: string) =>
	readFile(join(root, path), 'utf8').catch(() => undefined)

/** Whether package.json differs in nothing but the packages that were installed. */
function onlyInstalled(before: string, after: string | undefined, commands: string[][]) {
	const names = commands.flatMap((command) =>
		command
			.slice(2)
			.filter((part) => !part.startsWith('-'))
			.map((spec) => spec.replace(/(?<=.)@[^@]*$/, '')),
	)
	const rest = (code: string) => {
		const manifest = JSON.parse(code.replace(/^\uFEFF/, '')) as Manifest
		for (const field of ['dependencies', 'devDependencies'] as const) {
			const kept = { ...manifest[field] }
			names.forEach((name) => delete kept[name])
			manifest[field] = kept
		}
		return manifest
	}
	try {
		return isDeepStrictEqual(rest(before), rest(after!))
	} catch {
		return false
	}
}

const OUTPUTS = ['.cloudflare', '.wrangler']

/** Records, from before the first command, what each step of the run leaves. */
export async function tracker(root: string, found: Found, steps: Step[]) {
	const commands = steps.flatMap((step) => (step.type === 'run' ? step.commands : []))
	const planned = steps.flatMap((step) => (step.type === 'file' ? [step.path] : []))
	const gen = generated(found)
	// An ignored one can't be restored, and is rewritten by any build
	const restorable =
		!existsSync(join(root, gen)) ||
		(await succeeds(root, '--literal-pathspecs', 'ls-files', '--error-unmatch', '--', gen))
	const start = new Map<string, string | undefined>()
	for (const path of [...installFiles(found), ...planned, gen]) {
		start.set(path, await read(root, path))
	}
	const absent = [found.distDir, ...OUTPUTS].filter((path) => !existsSync(join(root, path)))
	/** The files this run changed, as it left them. */
	const left = new Map<string, string | undefined>()
	/** Those that someone else changed too. */
	const theirs = new Set<string>()
	let installed = false

	return {
		/** Call as soon as the install is over, however it went. */
		async installed() {
			installed = true
			for (const path of installFiles(found)) {
				left.set(path, await read(root, path))
			}
			const before = start.get('package.json')!
			if (!onlyInstalled(before, left.get('package.json'), commands)) {
				theirs.add('package.json')
			}
		},
		/** A file about to be edited as it is now, so it has to be what the install left. */
		editing(path: string, code: string) {
			if (left.has(path) && left.get(path) !== code) {
				theirs.add(path)
			}
		},
		wrote(path: string, code: string) {
			left.set(path, code)
		},
		async built() {
			if (restorable) {
				left.set(gen, await read(root, gen))
			}
		},
		async undo() {
			const restore: string[] = []
			const remove: string[] = []
			const look = new Set<string>()
			for (const [path, code] of left) {
				const now = await read(root, path)
				if (now === start.get(path)) {
					continue
				}
				if (now !== code || theirs.has(path)) {
					look.add(path)
				} else {
					;(start.get(path) === undefined ? remove : restore).push(path)
				}
			}
			const outputs: string[] = []
			for (const path of absent) {
				const unignored =
					// Ignored only until .gitignore is restored
					(path === '.cloudflare' && [...restore, ...remove].includes('.gitignore')) ||
					!(await succeeds(root, 'check-ignore', '-q', '--', path))
				if (existsSync(join(root, path)) && unignored) {
					outputs.push(path)
				}
			}
			for (const path of await changed(root, found)) {
				if (![...restore, ...remove, ...outputs].includes(path)) {
					look.add(path)
				}
			}
			const commands = [
				...(restore.length
					? [['git', '--literal-pathspecs', 'restore', '--staged', '--worktree', '--', ...restore]]
					: []),
				...(installed ? [[found.manager, 'install']] : []),
				// After the install, which writes a lockfile where there was none
				...(remove.length ? [['rm', '--', ...remove]] : []),
				...(outputs.length ? [['rm', '-rf', '--', ...outputs]] : []),
			]
			const text = commands.length
				? `To undo, in this folder:\n${commands.map((command) => `  ${command.map(quote).join(' ')}`).join('\n')}`
				: 'There is nothing to undo.'
			const also = look.size
				? `\n\nAlso changed, look at these yourself (no command above is for them):\n${[...look].map((path) => `  ${clean(path)}`).join('\n')}`
				: ''
			return { text: text + also, changed: [...restore, ...remove] }
		},
	}
}
