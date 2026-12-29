import { readdir, readFile } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { parse } from './app-facts.ts'

const SOURCE = /\.(?:[tj]sx?|[mc][tj]s)$/
// Types, tests, and the entries: the Worker imports the data, not the other way round
const SKIPPED =
	/\.d\.[mc]?ts$|\.(?:test|spec)\.|(?:^|\/)__tests__\/|^(?:worker|waku\.[^/]+)\.[^/]+$/

type Specifier = {
	type: string
	importKind?: string
	exportKind?: string
	imported?: { name?: string }
	local?: { name?: string }
}

/** Whether a module imports or re-exports `defineData` from the package, as a value. */
export function usesDefineData(path: string, code: string) {
	if (!code.includes('@obelism/stet') || !/defineData|\*/.test(code)) {
		return false
	}
	const parsed = parse(path, code)
	return parsed.program.body.some((statement) => {
		if (!('source' in statement) || statement.source?.value !== '@obelism/stet') {
			return false
		}
		if (statement.type === 'ExportAllDeclaration') {
			return statement.exportKind !== 'type'
		}
		if (statement.type !== 'ImportDeclaration' && statement.type !== 'ExportNamedDeclaration') {
			return false
		}
		const { importKind, exportKind, specifiers } = statement as {
			importKind?: string
			exportKind?: string
			specifiers: Specifier[]
		}
		return (
			(importKind ?? exportKind) !== 'type' &&
			specifiers.some(
				(specifier) =>
					specifier.type === 'ImportNamespaceSpecifier' ||
					(specifier.importKind !== 'type' &&
						specifier.exportKind !== 'type' &&
						(specifier.imported ?? specifier.local)?.name === 'defineData'),
			)
		)
	})
}

/** The files under the source folder that define data, relative to it. */
export async function findDataFiles(folder: string) {
	const files = (await readdir(folder, { recursive: true }))
		.map((file) => file.split(sep).join('/'))
		.filter((file) => SOURCE.test(file) && !SKIPPED.test(file))
		.sort()
	const found = await Promise.all(
		files.map(async (file) =>
			usesDefineData(file, await readFile(join(folder, file), 'utf8')) ? file : undefined,
		),
	)
	const data = found.filter((file) => file !== undefined)
	const query = data.find((file) => /[?#]/.test(file))
	if (query) {
		throw new Error(
			`[stet] src/${query} defines data, but Vite reads ? and # in a file name as a query. Rename it.`,
		)
	}
	return data
}
