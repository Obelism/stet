// In a workspace the package that the app resolves and the one next to Stet can be
// two versions, and the app's counts.
import { readFileSync } from 'node:fs'
import { findPackageJSON } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

/** The `package.json` of a package as the app resolves it, or else as Stet does. */
export function packageFile(name: string, root = process.cwd()) {
	for (const from of [pathToFileURL(join(root, 'package.json')), import.meta.url]) {
		try {
			const file = findPackageJSON(name, from)
			if (file) {
				return file
			}
		} catch {
			// Not installed there
		}
	}
}

export function packageVersion(name: string) {
	const file = packageFile(name)
	return file ? (JSON.parse(readFileSync(file, 'utf8')) as { version: string }).version : undefined
}

export function majorOf(version: string | undefined) {
	const major = Number(version?.split('.')[0])
	if (major !== 1 && major !== 2) {
		throw new Error(
			`[stet] @cloudflare/vite-plugin ${version ?? '(not installed)'} is not supported. Install version 1 or 2.`,
		)
	}
	return major
}

/** The major version of `@cloudflare/vite-plugin`. */
export const pluginMajor = () => majorOf(packageVersion('@cloudflare/vite-plugin'))
