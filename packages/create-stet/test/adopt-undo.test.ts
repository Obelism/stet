import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { manifest, onCloudflare, plain, write, type Files } from './fixtures.ts'
import { apply, fake, git, isInstall, repository, undo, undoCommands } from './harness.ts'

let folder: string
beforeEach(async () => {
	folder = await mkdtemp(join(tmpdir(), 'stet-undo-'))
})
afterEach(() => rm(folder, { recursive: true, force: true }))

const clean = () => git(folder, 'status', '--porcelain', '--untracked-files=all')

/** An app with its sources in `srcDir`, and the file Waku generates there. */
const sourcesIn = (srcDir: string): Files => ({
	'package.json': manifest(),
	'waku.config.ts': `import { defineConfig } from 'waku/config'

export default defineConfig({ srcDir: '${srcDir}' })
`,
	[`${srcDir}/pages/index.tsx`]: 'export default () => null\n',
	[`${srcDir}/pages.gen.ts`]: '// before\n',
})

type Situation = {
	app?: string
	files?: Files
	options?: Parameters<typeof apply>[1]
	/** Which command fails. */
	fails?: 'install' | 'build'
	/** What a build writes, besides `dist`. */
	builds?: Files
}

/**
 * Applies, with `user` writing its files during the install or the build, and
 * runs what was printed to undo with.
 */
async function scenario(
	{ app = '.', files = plain(), options, fails, builds = {} }: Situation,
	when?: 'install' | 'build',
	user: Files = {},
) {
	const root = await repository(folder, files, app)
	let done = false
	const { text, errors } = await apply(
		root,
		options,
		fake(async (command, cwd) => {
			const step = isInstall(command) ? 'install' : 'build'
			if (step === 'install') {
				await write(folder, { 'package-lock.json': '{ "new": true }\n' })
			} else {
				await write(cwd, { 'dist/out.js': '', ...builds })
			}
			if (step === when && !done) {
				done = true
				await write(root, user)
			}
			return step === fails ? 1 : 0
		}),
	)
	const output = errors.includes('To undo') ? errors : text
	await undo(folder, output, root)
	return { root, output }
}

const workspace = async (): Promise<Situation> => {
	await write(folder, {
		'package.json': '{ "private": true, "workspaces": ["apps/*"] }\n',
		'package-lock.json': '{}\n',
	})
	return { app: 'apps/www' }
}

describe('undoing, with no work of the user', () => {
	it.each<[string, () => Situation | Promise<Situation>]>([
		['a run', () => ({ files: onCloudflare() })],
		['a failed install', () => ({ fails: 'install' })],
		['a failed build', () => ({ fails: 'build' })],
		['a workspace', workspace],
		['a lockfile that was not there', () => ({})],
		[
			'.cloudflare and .wrangler',
			() => ({
				options: { cloudflare: 2 },
				builds: { '.cloudflare/output': '', '.wrangler/state': '' },
			}),
		],
		...['[s]rc', 'my src', '-src'].map((srcDir): [string, () => Situation] => [
			`sources in ${srcDir}`,
			() => ({ files: sourcesIn(srcDir), builds: { [`${srcDir}/pages.gen.ts`]: '// built\n' } }),
		]),
	])('leaves a clean tree after %s', async (_, situation) => {
		const { output } = await scenario(await situation())
		expect(output).not.toContain('Also changed')
		expect(clean()).toBe('')
	})
})

describe('undoing keeps the work of the user', () => {
	const edited = manifest({ scripts: { dev: 'waku dev', build: 'waku build', mine: 'echo' } })
	const during = ['install', 'build'] as const

	it.each<[string, Situation, Files]>([
		['a tracked file', {}, { 'src/pages/news.tsx': '// mine\n' }],
		['a new file', {}, { 'src/mine.ts': '// mine\n' }],
		['names with brackets', {}, { 'src/pages/[slug].tsx': '// mine\n' }],
		['names with spaces', {}, { 'my notes.txt': 'mine\n' }],
		['a name with a leading dash', {}, { '-rf': 'mine\n' }],
		['a planned file', { files: onCloudflare() }, { 'waku.config.ts': '// mine\n' }],
		['a file to be created', {}, { 'src/stet.ts': '// mine\n' }],
		['package.json', {}, { 'package.json': edited }],
		[
			'a file that a pattern would take',
			{ files: { ...sourcesIn('[s]rc'), 's/pages.gen.ts': '// theirs\n' } },
			{ 's/pages.gen.ts': '// mine\n', 's/stet.ts': '// mine\n' },
		],
	])('in %s', async (_, situation, user) => {
		for (const when of during) {
			const { root, output } = await scenario(situation, when, user)
			for (const [path, content] of Object.entries(user)) {
				const now = await readFile(join(root, path), 'utf8')
				// A generated or written file may have the run's change merged in
				expect(now, `${path} during ${when}`).toContain(
					path === 'package.json' ? '"mine"' : content.trim(),
				)
			}
			expect(undoCommands(output).join('\n')).not.toContain('mine')
			await rm(folder, { recursive: true, force: true })
			folder = await mkdtemp(join(tmpdir(), 'stet-undo-'))
		}
	})

	it.each([
		['waku.config.ts', onCloudflare()],
		['wrangler.jsonc', onCloudflare()],
		['src/stet.ts', plain()],
		['package.json', plain()],
	])('in %s, which the run wrote and the user edited after', async (path, files) => {
		const root = await repository(folder, files)
		const { text } = await apply(
			root,
			{},
			fake(async (command) => {
				if (!isInstall(command)) {
					const now = await readFile(join(root, path), 'utf8')
					await write(root, {
						[path]: path === 'package.json' ? `${now} ` : `${now}// mine\n`,
					})
				}
			}),
		)
		expect(text).toContain(`Also changed, look at these yourself`)
		expect(text.split('Also changed')[1]).toContain(`  ${path}\n`)
		expect(undoCommands(text).join(' ')).not.toContain(path)
		const mine = await readFile(join(root, path), 'utf8')
		await undo(folder, text)
		expect(await readFile(join(root, path), 'utf8')).toBe(mine)
	})

	it('in a .cloudflare that was there before', async () => {
		const root = await repository(folder)
		await write(folder, {
			'.git/info/exclude': '.cloudflare\n',
			'.cloudflare/data': 'mine\n',
		})
		const { text } = await apply(root, { cloudflare: 2 })
		expect(undoCommands(text).join(' ')).not.toContain('.cloudflare')
		await undo(folder, text)
		expect(await readFile(join(root, '.cloudflare/data'), 'utf8')).toBe('mine\n')
	})

	it.each([
		['--skip-worktree', 'waku.config.ts'],
		['--assume-unchanged', 'wrangler.jsonc'],
		['--skip-worktree', 'package-lock.json'],
	])('by refusing a file marked %s: %s', async (flag, path) => {
		const root = await repository(folder, { ...onCloudflare(), 'package-lock.json': '{}\n' })
		git(folder, 'update-index', flag, path)
		await write(root, { [path]: `${await readFile(join(root, path), 'utf8')}\n// mine\n` })
		const { code, commands, errors } = await apply(root)
		expect([code, commands]).toEqual([1, []])
		expect(errors).toContain('git is told to skip changes')
	})

	it('by refusing a lockfile that git ignores', async () => {
		await write(folder, { '.gitignore': '' })
		const root = await repository(folder, { ...plain(), '.gitignore': 'package-lock.json\n' })
		await write(root, { 'package-lock.json': '{}\n' })
		const { code, errors } = await apply(root)
		expect(code).toBe(1)
		expect(errors).toContain('package-lock.json is not tracked by git')
	})

	it('and says when an install did nothing', async () => {
		const root = await repository(folder, onCloudflare())
		const { code, errors } = await apply(root, {}, { runner: async () => 0, commands: [] })
		expect(code).toBe(1)
		expect(errors).toContain('Is dry-run set in an .npmrc?')
		expect(clean()).toBe('')
	})
})
