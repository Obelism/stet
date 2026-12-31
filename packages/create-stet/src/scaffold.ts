import { existsSync } from 'node:fs'
import { cp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'

/** The major version of `@cloudflare/vite-plugin` the app is set up for. */
export type CloudflarePlugin = 1 | 2

export type Versions = {
	dependencies: Record<string, string>
	devDependencies: Record<string, string>
}

export const USAGE =
	'Usage: npm create @obelism/stet@latest <name> [-- [--static] [--cloudflare 1|2]]. Use . for this folder.\nFor an existing Waku app, in its folder: npm create @obelism/stet@latest adopt [-- [--dry-run] [--yes] [--cloudflare 1|2]]'

/** Why this can't be the name of a Worker, its folder and its package. */
export function nameError(name: string) {
	if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(name)) {
		return `"${name}" can't name a Worker. Use up to 63 lowercase letters, digits and dashes, not starting or ending with a dash.`
	}
}

export function parseArguments(all: string[]) {
	// npm takes the `--` itself, pnpm hands it on
	const args = all.filter((argument) => argument !== '--')
	const names: string[] = []
	let isStatic = false
	let dryRun = false
	let yes = false
	let cloudflare: CloudflarePlugin | undefined
	for (let index = 0; index < args.length; index++) {
		const argument = args[index]!
		const [flag, inline] = argument.split(/=(.*)/s)
		if (argument === '--static') {
			isStatic = true
		} else if (argument === '--dry-run') {
			dryRun = true
		} else if (argument === '--yes') {
			yes = true
		} else if (flag === '--cloudflare') {
			const value = inline ?? args[++index]
			if (value !== '1' && value !== '2') {
				throw new Error(`--cloudflare takes 1 or 2, not "${value ?? ''}". ${USAGE}`)
			}
			cloudflare = value === '1' ? 1 : 2
		} else if (argument.startsWith('-') || names.length) {
			throw new Error(`Unexpected "${argument}". ${USAGE}`)
		} else {
			names.push(argument)
		}
	}
	const adopt = names[0] === 'adopt'
	if (adopt && isStatic) {
		throw new Error(`--static is for a new app, not for adopt. ${USAGE}`)
	}
	if (!adopt && (dryRun || yes)) {
		throw new Error(`${dryRun ? '--dry-run' : '--yes'} is for adopt. ${USAGE}`)
	}
	return {
		name: names[0],
		isStatic,
		cloudflare,
		...(adopt && { name: undefined, adopt, dryRun, yes }),
	}
}

/** The package manager that ran this, from the user agent it sets. */
export function packageManager(userAgent = '') {
	const name = userAgent.split('/')[0]
	return name === 'pnpm' || name === 'yarn' || name === 'bun' ? name : 'npm'
}

/** Where the app goes, and what it is called: `.` is this folder, under its name. */
export function destination(argument: string, cwd: string) {
	const target = resolve(cwd, argument)
	const here = argument === '.' || argument === './'
	const name = here ? basename(target) : argument
	if (argument === 'adopt') {
		throw new Error(
			'"adopt" is the command for an existing app, so no app can be called that. Give another name.',
		)
	}
	const invalid = nameError(name)
	if (invalid) {
		throw new Error(here ? `${invalid} It is the name of this folder.` : invalid)
	}
	return { target, name, here }
}

export function nextSteps(name: string, manager: string, here = false) {
	return `Created ${name}. Next:

${here ? '' : `  cd ${name}\n`}  ${manager} install
  ${manager} run dev

Publish it with \`${manager} run deploy\`.`
}

// Cached pages and their data, which a static site can't have
const NOT_STATIC = ['src/pages/cached.tsx', 'src/data']

export async function assertEmpty(target: string, name: string) {
	if (existsSync(target) && (await readdir(target)).some((entry) => entry !== '.git')) {
		throw new Error(`${name} is not empty. Give another name, or remove what is in it.`)
	}
}

export async function scaffold(
	target: string,
	name: string,
	{
		isStatic,
		cloudflare,
		versions,
		templates,
	}: {
		isStatic: boolean
		cloudflare: CloudflarePlugin
		versions: Record<CloudflarePlugin, Versions>
		templates: string
	},
) {
	const invalid = nameError(name)
	if (invalid) {
		throw new Error(invalid)
	}
	await assertEmpty(target, name)
	await cp(join(templates, 'template'), target, { recursive: true })
	if (isStatic) {
		for (const path of NOT_STATIC) {
			await rm(join(target, path), { recursive: true })
		}
		await cp(join(templates, 'template-static'), target, { recursive: true })
	}
	if (cloudflare === 2) {
		await cp(join(templates, 'template-cf'), target, { recursive: true })
		if (isStatic) {
			await cp(join(templates, 'template-cf-static'), target, { recursive: true })
		}
		await rm(join(target, 'wrangler.jsonc'))
	}
	// npm leaves a .gitignore out of a package
	await rename(join(target, '_gitignore'), join(target, '.gitignore'))

	const config = cloudflare === 2 ? 'cloudflare.config.ts' : 'wrangler.jsonc'
	for (const file of [config, 'README.md']) {
		const path = join(target, file)
		await writeFile(path, (await readFile(path, 'utf8')).replaceAll('{{name}}', name))
	}
	const path = join(target, 'package.json')
	const manifest = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
	await writeFile(
		path,
		`${JSON.stringify({ name, ...manifest, ...versions[cloudflare] }, null, '\t')}\n`,
	)
}
