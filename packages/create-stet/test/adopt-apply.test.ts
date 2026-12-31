import { execFileSync } from 'node:child_process'
import { chmod, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { versions } from '../scripts/versions.ts'
import { buildCommand, type Runner } from '../src/adopt-apply.ts'
import { adopt } from '../src/adopt.ts'
import type { Found } from '../src/adopt-find.ts'
import { parseArguments } from '../src/scaffold.ts'
import {
	installed,
	manifest,
	onCloudflare,
	plain,
	recorder,
	snapshot,
	write,
	type Files,
} from './fixtures.ts'

const templates = fileURLToPath(new URL('..', import.meta.url))

let folder: string
beforeEach(async () => {
	folder = await mkdtemp(join(tmpdir(), 'stet-apply-'))
})
afterEach(() => rm(folder, { recursive: true, force: true }))

const git = (...args: string[]) =>
	execFileSync(
		'git',
		[
			'-c',
			'user.name=Test',
			'-c',
			'user.email=test@example.com',
			'-c',
			'commit.gpgsign=false',
		].concat(args),
		{ cwd: folder, encoding: 'utf8' },
	)

const commit = () => {
	git('add', '--all')
	git('commit', '--quiet', '--message', 'x')
}

async function repository(files: Files = plain(), app = '.') {
	await write(folder, { '.gitignore': 'node_modules\ndist\n' })
	await write(join(folder, app), { ...files, ...installed() })
	git('init', '--quiet')
	commit()
	return join(folder, app)
}

/** Installs by writing the dependency, as a package manager does. */
function fake(on: (command: string[], cwd: string) => Promise<number | void> = async () => {}) {
	const commands: string[] = []
	const runner: Runner = async (command, cwd) => {
		commands.push(command.join(' '))
		if (command[1] === 'i') {
			const path = join(cwd, 'package.json')
			const content = JSON.parse(await readFile(path, 'utf8')) as {
				dependencies: Record<string, string>
			}
			content.dependencies[`added-${commands.length}`] = '1.0.0'
			await writeFile(path, `${JSON.stringify(content, null, 2)}\n`)
		}
		return (await on(command, cwd)) ?? 0
	}
	return { runner, commands }
}

async function apply(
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

const read = (path: string) => readFile(join(folder, path), 'utf8')

/** Runs what was printed to undo with, but for the install. */
function undo(text: string, cwd = folder) {
	const commands = text.split('\n').filter((line) => /^ {2}(git|rm) /.test(line))
	execFileSync('bash', ['-ec', commands.join('\n')], { cwd })
}

describe('applying', () => {
	it('installs, writes what the plan has, and builds', async () => {
		const root = await repository(onCloudflare())
		const { code, commands, text } = await apply(root)
		expect(code).toBe(0)
		expect(commands[0]).toContain('npm i @obelism/stet@')
		expect(commands.at(-1)).toBe('npm run build')
		expect(await read('waku.config.ts')).toContain('...stet({ plugins: [')
		// Printed with … but written as it is
		expect(await read('wrangler.jsonc')).toContain('hunter2')
		for (const [, , content] of await snapshot(folder)) {
			expect(content).not.toContain('…')
		}
		expect(await read('src/stet.ts')).toContain('bypass')
		expect(text).toContain('Nothing was committed or deployed.')
		expect(git('log', '--oneline').trim().split('\n')).toHaveLength(1)
	})

	it('adds the deploy script to the package.json the install left', async () => {
		const root = await repository()
		await apply(root)
		const content = JSON.parse(await read('package.json')) as {
			scripts: Record<string, string>
			dependencies: Record<string, string>
		}
		expect(content.scripts.deploy).toBe('waku build && wrangler deploy')
		expect(Object.keys(content.dependencies)).toContain('added-1')
	})

	it('prints commands that undo it, in a workspace too', async () => {
		await write(folder, { 'package.json': '{ "private": true, "workspaces": ["apps/*"] }\n' })
		await write(folder, { 'package-lock.json': '{}\n' })
		const root = await repository(plain(), 'apps/www')
		const { text } = await apply(
			root,
			{},
			fake(async (command, cwd) => {
				if (command[1] === 'i') {
					await writeFile(join(folder, 'package-lock.json'), '{ "new": true }\n')
				}
				if (command[1] === 'run') {
					await write(cwd, { 'src/pages.gen.ts': '// built\n' })
				}
			}),
		)
		expect(text).toContain(
			'git restore --staged --worktree -- package.json ../../package-lock.json',
		)
		expect(text).toContain('npm install')
		undo(text, root)
		expect(git('status', '--porcelain', '--untracked-files=all')).toBe('')
	})

	it('removes .cloudflare, which is only ignored until .gitignore is restored', async () => {
		const root = await repository()
		const { text } = await apply(
			root,
			{ cloudflare: 2 },
			fake(async (command, cwd) => {
				if (command[1] === 'run') {
					await write(cwd, { '.cloudflare/output': '' })
				}
			}),
		)
		// The v2 plan has a manual step for nothing, so it builds
		undo(text)
		expect(git('status', '--porcelain', '--untracked-files=all')).toBe('')
	})

	it.each([
		['no', false],
		['yes', true],
	])('asks, and takes %s', async (_, answer) => {
		const root = await repository()
		const before = await snapshot(folder)
		const { code, commands } = await apply(root, {
			yes: false,
			confirm: async () => answer,
		})
		expect(code).toBe(0)
		if (!answer) {
			expect(commands).toEqual([])
			expect(await snapshot(folder)).toEqual(before)
		} else {
			expect(commands.at(-1)).toBe('npm run build')
		}
	})

	it.each([
		['--dry-run', { dryRun: true }, 'Nothing was changed.'],
		['no terminal', { yes: false }, 'add --yes'],
	])('only shows the plan with %s', async (_, options, expected) => {
		const root = await repository()
		const before = await snapshot(folder)
		const { code, commands, text } = await apply(root, options)
		expect([code, commands]).toEqual([0, []])
		expect(text).toContain('Steps')
		expect(text).toContain(expected)
		expect(await snapshot(folder)).toEqual(before)
	})

	it('takes --yes and --dry-run for adopt only', () => {
		expect(parseArguments(['adopt', '--yes'])).toMatchObject({ yes: true, dryRun: false })
		expect(() => parseArguments(['my-app', '--yes'])).toThrow('--yes is for adopt')
	})
})

describe('what is refused', () => {
	const refused = async (root: string, reason: string) => {
		const before = await snapshot(folder)
		const { code, commands, errors, text } = await apply(root, {
			yes: false,
			confirm: () => {
				throw new Error('asked')
			},
		})
		expect([code, commands]).toEqual([1, []])
		expect(text).toContain('Steps')
		expect(errors).toContain(reason)
		expect(await snapshot(folder)).toEqual(before)
	}

	it('no git repository', async () => {
		await write(folder, { ...plain(), ...installed() })
		await refused(folder, 'not in a git repository')
	})

	it.each([
		['a change', 'src/pages/index.tsx'],
		['an untracked file', 'notes.txt'],
	])('%s in the app', async (_, path) => {
		const root = await repository()
		await write(root, { [path]: 'export default () => null\n' })
		await refused(root, `uncommitted changes (${path})`)
	})

	it.each(['package.json', 'package-lock.json'])(
		'a change in the %s of the workspace',
		async (file) => {
			await write(folder, {
				'package.json': '{ "private": true, "workspaces": ["apps/*"] }\n',
				'package-lock.json': '{}\n',
			})
			const root = await repository(plain(), 'apps/www')
			await write(folder, { [file]: '{ "workspaces": ["apps/*"] }\n' })
			await refused(root, `uncommitted changes (../../${file})`)
		},
	)

	it('a file that git would not restore', async () => {
		await write(folder, { '.gitignore': '' })
		const root = await repository({ ...onCloudflare(), '.gitignore': 'wrangler.jsonc\n' })
		await refused(root, 'wrangler.jsonc is not tracked by git')
	})

	it('an untracked file that the git config hides', async () => {
		const root = await repository()
		git('config', 'status.showUntrackedFiles', 'no')
		await write(root, { 'notes.txt': '' })
		await refused(root, 'uncommitted changes (notes.txt)')
	})

	it('pnpm without the build scripts allowed', async () => {
		const root = await repository({ ...plain(), 'pnpm-lock.yaml': '' })
		await refused(root, 'pnpm would refuse the build scripts')
		await write(root, { 'pnpm-workspace.yaml': 'allowBuilds:\n  esbuild: true\n  workerd: true\n' })
		git('add', '-A')
		git('commit', '-qm', 'Allow')
		expect((await apply(root)).code).toBe(0)
	})

	it('Windows', async () => {
		const root = await repository()
		const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
		await refused(root, 'Windows is not supported yet')
		platform.mockRestore()
	})

	it('a new file that git ignores', async () => {
		const root = await repository({ ...plain(), '.gitignore': 'stet.ts\n' })
		await refused(root, 'git ignores src/stet.ts')
	})
})

describe('what fails', () => {
	it.each([
		['changed', 'waku.config.ts', () => write(folder, { 'waku.config.ts': '// mine\n' })],
		['appeared', 'src/stet.ts', () => write(folder, { 'src/stet.ts': '// mine\n' })],
		['became a link', 'src/stet.ts', () => symlink('nowhere', join(folder, 'src/stet.ts'))],
	])('a file that %s after the plan: nothing is changed', async (_, path, change) => {
		const root = await repository(onCloudflare())
		const { code, commands, errors } = await apply(root, {
			yes: false,
			confirm: async () => {
				await change()
				return true
			},
		})
		expect([code, commands]).toEqual([1, []])
		expect(errors).toContain(`${path} changed since the plan was made. Nothing was changed.`)
	})

	it('work done while the question was open: nothing is changed', async () => {
		const root = await repository()
		const { code, commands, errors } = await apply(root, {
			yes: false,
			confirm: async () => {
				await write(folder, { 'mine.txt': '' })
				return true
			},
		})
		expect([code, commands]).toEqual([1, []])
		expect(errors).toContain('uncommitted changes (mine.txt)')
	})

	it('a file that changes during the install: no file is written', async () => {
		const root = await repository(onCloudflare())
		const { code, errors } = await apply(
			root,
			{},
			fake(() => write(folder, { 'waku.config.ts': '// mine\n' })),
		)
		expect(code).toBe(1)
		expect(errors).toContain('no file was written')
		expect(await read('wrangler.jsonc')).toContain('"main"')
	})

	it('the install: no file is written', async () => {
		const root = await repository(onCloudflare())
		const { code, commands, errors } = await apply(
			root,
			{},
			fake(async () => 1),
		)
		expect(code).toBe(1)
		expect(commands).toHaveLength(1)
		expect(errors).toContain('No file of the plan was written')
		expect(await read('wrangler.jsonc')).toContain('"main"')
		undo(errors)
		expect(git('status', '--porcelain', '--untracked-files=all')).toBe('')
	})

	it('a write halfway: the files are put back', async () => {
		const root = await repository(onCloudflare())
		const before = await read('waku.config.ts')
		await chmod(join(folder, 'wrangler.jsonc'), 0o444)
		const { code, commands, errors } = await apply(root)
		expect(code).toBe(1)
		expect(errors).toContain('Writing failed')
		expect(errors).toContain('The files are as they were.')
		expect(await read('waku.config.ts')).toBe(before)
		expect(commands.at(-1)).not.toBe('npm run build')
		await expect(read('src/stet.ts')).rejects.toThrow('ENOENT')
	})

	it('the build: the changes are kept', async () => {
		const root = await repository()
		const { code, errors } = await apply(
			root,
			{},
			fake(async (command) => (command[1] === 'run' ? 1 : 0)),
		)
		expect(code).toBe(1)
		expect(errors).toContain('The build failed. The changes are made and kept.')
		expect(errors).toContain('npm run build')
		expect(await read('src/stet.ts')).toContain('bypass')
		undo(errors)
		expect(git('status', '--porcelain', '--untracked-files=all')).toBe('')
	})

	it.each([
		['the install', 'i', 'Stopped during the install'],
		['the build', 'run', 'The build was stopped'],
	])('Ctrl+C during %s says what is left', async (_, argument, expected) => {
		const root = await repository()
		const { code, errors } = await apply(
			root,
			{},
			fake(async (command) => {
				if (command[1] === argument) {
					process.emit('SIGINT', 'SIGINT')
				}
			}),
		)
		expect(code).toBe(130)
		expect(errors).toContain(expected)
		expect(errors).toContain('To undo')
	})
})

describe('the build', () => {
	it('does not happen when something is left to do first', async () => {
		const root = await repository({
			...plain(),
			'waku.config.ts':
				"import { defineConfig } from 'waku/config'\n\nexport default defineConfig({ ...rest })\n",
		})
		const { code, commands, text } = await apply(root)
		expect(code).toBe(0)
		expect(commands.every((command) => command.startsWith('npm i'))).toBe(true)
		expect(text).toContain('Not built yet.')
		expect(text).toContain('Then build with: npm run build')
	})

	it('runs only waku build when the script deploys', async () => {
		const root = await repository({
			...plain(),
			'package.json': manifest({ scripts: { build: 'waku build && wrangler deploy' } }),
		})
		const { commands, text } = await apply(root)
		expect(commands.at(-1)).toBe('npx --no -- waku build')
		expect(text).toContain('may do more than build')
	})

	it.each<[Record<string, string>, boolean]>([
		[{ build: 'waku build' }, true],
		[{ build: 'tsc --noEmit && NODE_ENV=production waku build' }, true],
		[{ build: 'npm run types && waku build', types: 'wrangler types' }, true],
		[{ build: 'waku build && npm run release', release: 'wrangler deploy' }, false],
		[{ build: 'waku build', postbuild: 'wrangler deploy' }, false],
		[{ build: 'prisma migrate deploy && waku build' }, false],
		[{ build: 'waku build; wrangler deploy' }, false],
		[{ build: 'waku build & wrangler deploy' }, false],
		[{ build: 'waku build && node scripts/after.js' }, false],
		[{ build: 'npm run build' }, false],
		[{}, false],
	])('runs the script of %o: %s', (scripts, own) => {
		const { command } = buildCommand({ manifest: { scripts }, manager: 'npm' } as Found)
		expect(command.join(' ')).toBe(own ? 'npm run build' : 'npx --no -- waku build')
	})
})
