// Runs the checks against another Waku than the pinned one, in a copy of the
// repository: `npm run test:waku -- latest`, `main`, or a version. `WAKU_KEEP=1`
// leaves the copy behind.
import { execFileSync, spawn } from 'node:child_process'
import {
	appendFileSync,
	cpSync,
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stripVTControlCharacters } from 'node:util'

const repo = fileURLToPath(new URL('../../..', import.meta.url))
const PKG_PR_NEW = 'https://pkg.pr.new/wakujs/waku/waku'
const STEPS = ['build', 'typecheck', 'test', 'test:existing']
// What names a failure: tests of Node and Vitest, and the compiler
const FAILURE = /^\s*✖ (?!failing tests)|^\s*FAIL |error TS\d+/

type Manifest = Partial<
	Record<'dependencies' | 'devDependencies' | 'peerDependencies', Record<string, string>>
>
const readJson = <Json>(file: string) => JSON.parse(readFileSync(file, 'utf8')) as Json

const pinned = readJson<Manifest>(join(repo, 'packages/stet/package.json')).peerDependencies!.waku!

function report(lines: string[]) {
	const text = `${lines.join('\n')}\n`
	console.log(`\n${text}`)
	if (process.env.GITHUB_STEP_SUMMARY) {
		appendFileSync(process.env.GITHUB_STEP_SUMMARY, text)
	}
}

/** What to install, or nothing when it is the pinned version. */
async function resolve(target: string) {
	if (target === 'main') {
		const { ok, headers } = await fetch(`${PKG_PR_NEW}@main`, { method: 'HEAD' })
		const commit = headers.get('x-commit-key')?.split(':').at(-1)
		if (!ok || !commit) {
			throw new Error('pkg.pr.new has no build of the main branch of Waku')
		}
		return { spec: `${PKG_PR_NEW}@${commit}`, name: `main (${commit.slice(0, 7)})` }
	}
	if (target !== 'latest') {
		return { spec: target, name: target }
	}
	const latest = execFileSync('npm', ['view', 'waku@latest', 'version'], {
		encoding: 'utf8',
	}).trim()
	return latest === pinned ? undefined : { spec: latest, name: `latest (${latest})` }
}

// Unreleased code runs here: it gets nothing that may be a credential
const env = Object.fromEntries(
	['PATH', 'HOME', 'USER', 'SHELL', 'LANG', 'TMPDIR'].map((name) => [name, process.env[name]]),
)

function run(command: string, args: string[], cwd: string) {
	console.log(`\n$ ${command} ${args.join(' ')}`)
	const child = spawn(command, args, { cwd, env: { ...env, CI: 'true', NO_COLOR: '1' } })
	let output = ''
	for (const stream of [child.stdout, child.stderr]) {
		stream.setEncoding('utf8').on('data', (text: string) => {
			output += text
			process.stdout.write(text)
		})
	}
	return new Promise<{ failed: boolean; output: string }>((done) => {
		child.on('close', (status) => done({ failed: status !== 0, output }))
	})
}

/** The lines of a failed step that say what broke, or else its last ones. */
function failures(output: string) {
	const lines = stripVTControlCharacters(output).split('\n')
	const named = lines
		.filter((line) => FAILURE.test(line))
		.map((line) => line.trim().replace(/ \([\d.]+m?s\)$/, ''))
	const found = named.length ? [...new Set(named)] : lines.filter(Boolean).slice(-25)
	return ['```', ...found.slice(0, 40), '```']
}

/** Else npm keeps the pinned Waku where the lockfile has it. */
function override(root: string, spec: string) {
	const manifestFile = join(root, 'package.json')
	const manifest = readJson<object>(manifestFile)
	writeFileSync(
		manifestFile,
		JSON.stringify({ ...manifest, overrides: { waku: spec } }, null, '\t'),
	)
	const lockFile = join(root, 'package-lock.json')
	const lock = readJson<{ packages: Record<string, object> }>(lockFile)
	delete lock.packages['node_modules/waku']
	writeFileSync(lockFile, JSON.stringify(lock))
}

function copy(to: string, spec: string) {
	const files = execFileSync('git', ['ls-files', '-coz', '--exclude-standard'], {
		cwd: repo,
		encoding: 'utf8',
	})
	for (const file of files.split('\0')) {
		if (file && existsSync(join(repo, file))) {
			cpSync(join(repo, file), join(to, file), { verbatimSymlinks: true })
		}
	}
	for (const workspaces of ['apps', 'packages']) {
		for (const folder of readdirSync(join(to, workspaces))) {
			const file = join(to, workspaces, folder, 'package.json')
			if (!existsSync(file)) {
				continue
			}
			const manifest = readJson<Manifest>(file)
			for (const kind of ['dependencies', 'devDependencies'] as const) {
				if (manifest[kind]?.waku) {
					manifest[kind].waku = spec
				}
			}
			if (manifest.peerDependencies?.waku) {
				manifest.peerDependencies.waku = '*'
			}
			writeFileSync(file, JSON.stringify(manifest, null, '\t'))
		}
	}
}

/** Fails when the checks would run against another Waku than asked for. */
function checkInstalled(root: string, spec: string) {
	const { packages } = readJson<{
		packages: Record<string, { version: string; resolved?: string }>
	}>(join(root, 'package-lock.json'))
	const installed = Object.entries(packages).filter(([path]) =>
		/(^|\/)node_modules\/waku$/.test(path),
	)
	const wanted = ({ version, resolved }: { version: string; resolved?: string }) =>
		spec.startsWith('https:') ? resolved === spec : version === spec
	if (installed.length !== 1 || !wanted(installed[0]![1])) {
		throw new Error(`npm did not install ${spec}: ${JSON.stringify(installed)}`)
	}
}

const target = process.argv[2]
if (!target) {
	throw new Error('Say which Waku: `latest`, `main` or a version')
}
const notChecked = (error: unknown) => {
	report([
		`## Waku ${target}`,
		'',
		`Not checked: ${error instanceof Error ? error.message : String(error)}`,
	])
	process.exit(1)
}
const waku = await resolve(target).catch(notChecked)
if (!waku) {
	report([`## Waku latest`, '', `Skipped: it is ${pinned}, the pinned version.`])
	process.exit()
}

const root = mkdtempSync(join(tmpdir(), 'stet-waku-'))
const results: string[] = []
const details: string[] = []
try {
	copy(root, waku.spec)
	override(root, waku.spec)
	// `--ignore-scripts`: nothing of the new packages runs before it is used
	const remote = waku.spec.startsWith('https:') ? ['--allow-remote=all'] : []
	const flags = ['--ignore-scripts', '--no-audit', '--no-fund', ...remote]
	const install = await run('npm', ['install', ...flags], root)
	if (install.failed) {
		results.push('| install | failed |')
		details.push('', '### install', ...failures(install.output))
	} else {
		checkInstalled(root, waku.spec)
		for (const step of STEPS) {
			const { failed, output } = await run('npm', ['run', step], root)
			results.push(`| ${step} | ${failed ? 'failed' : 'passed'} |`)
			if (failed) {
				details.push('', `### ${step}`, ...failures(output))
			}
		}
	}
} catch (error) {
	results.push('| install | failed |')
	details.push('', String(error))
} finally {
	if (process.env.WAKU_KEEP) {
		console.log(`The copy is in ${root}`)
	} else {
		rmSync(root, { recursive: true, force: true })
	}
}
report([
	`## Waku ${waku.name}, against the pinned ${pinned}`,
	'',
	'| Step | Result |',
	'| --- | --- |',
	...results,
	...details,
])
process.exitCode = details.length ? 1 : 0
