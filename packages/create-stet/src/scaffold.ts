import { existsSync } from 'node:fs'
import { cp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'

export type Versions = {
	dependencies: Record<string, string>
	devDependencies: Record<string, string>
}

export const USAGE =
	'Usage: npm create @obelism/stet@latest <name> [-- --static]. Use . for this folder'

/** Why this can't be the name of a Worker, its folder and its package. */
export function nameError(name: string) {
	if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(name)) {
		return `"${name}" can't name a Worker. Use up to 63 lowercase letters, digits and dashes, not starting or ending with a dash.`
	}
}

export function parseArguments(all: string[]) {
	// npm takes the `--` itself, pnpm hands it on
	const args = all.filter((argument) => argument !== '--')
	const flags = args.filter((argument) => argument.startsWith('-'))
	const names = args.filter((argument) => !argument.startsWith('-'))
	const unknown = flags.find((flag) => flag !== '--static')
	if (unknown || names.length > 1) {
		throw new Error(`Unexpected "${unknown ?? names[1]}". ${USAGE}`)
	}
	return { name: names[0], isStatic: flags.includes('--static') }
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

export async function scaffold(
	target: string,
	name: string,
	{ isStatic, versions, templates }: { isStatic: boolean; versions: Versions; templates: string },
) {
	const invalid = nameError(name)
	if (invalid) {
		throw new Error(invalid)
	}
	if (existsSync(target) && (await readdir(target)).some((entry) => entry !== '.git')) {
		throw new Error(`${name} is not empty. Give another name, or remove what is in it.`)
	}
	await cp(join(templates, 'template'), target, { recursive: true })
	if (isStatic) {
		for (const path of NOT_STATIC) {
			await rm(join(target, path), { recursive: true })
		}
		await cp(join(templates, 'template-static'), target, { recursive: true })
	}
	// npm leaves a .gitignore out of a package
	await rename(join(target, '_gitignore'), join(target, '.gitignore'))

	for (const file of ['wrangler.jsonc', 'README.md']) {
		const path = join(target, file)
		await writeFile(path, (await readFile(path, 'utf8')).replaceAll('{{name}}', name))
	}
	const path = join(target, 'package.json')
	const manifest = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
	await writeFile(path, `${JSON.stringify({ name, ...manifest, ...versions }, null, '\t')}\n`)
}
