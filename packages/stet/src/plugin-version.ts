import { readFileSync } from 'node:fs'
import { findPackageJSON } from 'node:module'

/** The version of a package, as the import of this package resolves it. */
export function packageVersion(name: string) {
	const file = findPackageJSON(name, import.meta.url)
	return file ? (JSON.parse(readFileSync(file, 'utf8')) as { version: string }).version : undefined
}

export const majorOf = (version: string | undefined) => (version?.startsWith('2.') ? 2 : 1)

/** The major version of `@cloudflare/vite-plugin`. */
export const pluginMajor = () => majorOf(packageVersion('@cloudflare/vite-plugin'))
