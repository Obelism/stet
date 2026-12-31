// A committed app in a temporary git repository, and a package manager that only writes.

import { execFileSync } from 'node:child_process'
import { chmod, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { versions } from '../scripts/versions.ts'
import type { Runner } from '../src/adopt-apply.ts'
import { adopt } from '../src/adopt.ts'
import { installed, plain, recorder, write, type Files } from './fixtures.ts'

const templates = fileURLToPath(new URL('..', import.meta.url))

export const git = (folder: string, ...args: string[]) =>
	execFileSync(
		'git',
		[
			'-c',
			'user.name=Test',
			'-c',
			'user.email=test@example.com',
			'-c',
			'commit.gpgsign=false',
			// Runs on after a commit, and changes .git while a test reads it
			'-c',
			'maintenance.auto=false',
		].concat(args),
		{ cwd: folder, encoding: 'utf8' },
	)

export const commit = (folder: string) => {
	git(folder, 'add', '--all')
	git(folder, 'commit', '--quiet', '--message', 'x')
}

export async function repository(folder: string, files: Files = plain(), app = '.') {
	await write(folder, { '.gitignore': 'node_modules\ndist\n' })
	await write(join(folder, app), { ...files, ...installed() })
	git(folder, 'init', '--quiet')
	commit(folder)
	return join(folder, app)
}

/** What `npm i <specs>` or `pnpm add <specs>` does to package.json. */
async function add(command: string[], cwd: string) {
	const path = join(cwd, 'package.json')
	const content = JSON.parse(await readFile(path, 'utf8')) as Record<string, Record<string, string>>
	const field = command.includes('-D') ? 'devDependencies' : 'dependencies'
	for (const spec of command.slice(2).filter((part) => !part.startsWith('-'))) {
		const at = spec.lastIndexOf('@')
		content[field] = { ...content[field], [spec.slice(0, at)]: spec.slice(at + 1) }
	}
	await writeFile(path, `${JSON.stringify(content, null, 2)}\n`)
}

export const isInstall = (command: string[]) => command[1] === 'i' || command[1] === 'add'

/** Installs by writing the dependencies, then does what a test wants. */
export function fake(
	on: (command: string[], cwd: string) => Promise<number | void> = async () => {},
) {
	const commands: string[] = []
	const runner: Runner = async (command, cwd) => {
		commands.push(command.join(' '))
		if (isInstall(command)) {
			await add(command, cwd)
		}
		return (await on(command, cwd)) ?? 0
	}
	return { runner, commands }
}

export async function apply(
	root: string,
	{ yes = true, ...options }: Partial<Parameters<typeof adopt>[1]> = {},
	runner = fake(),
) {
	const output = recorder()
	const code = await adopt(root, {
		versions: versions(),
		templates,
		yes,
		runner: runner.runner,
		output,
		...options,
	})
	return { code, commands: runner.commands, text: output.text(), errors: output.errors() }
}

/** The commands of the last `To undo` block. */
export const undoCommands = (text: string) =>
	(text.split('To undo, in this folder:\n')[1]?.split('\n\n')[0] ?? '')
		.split('\n')
		.map((line) => line.trim())

/** Runs them in a shell, with package managers that do nothing. */
export async function undo(folder: string, text: string, cwd = folder) {
	const bin = join(folder, '.git/bin')
	await write(bin, { npm: '#!/bin/sh\n', pnpm: '#!/bin/sh\n' })
	await Promise.all(['npm', 'pnpm'].map((name) => chmod(join(bin, name), 0o755)))
	execFileSync('bash', ['-ec', undoCommands(text).join('\n')], {
		cwd,
		env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
	})
}
