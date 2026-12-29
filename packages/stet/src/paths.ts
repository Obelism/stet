import nodePath from 'node:path'

/** `file` as seen from `root`, with `/` on every system. */
export const sourcePath = (root: string, file: string, path: typeof nodePath = nodePath) =>
	path.relative(root, file).split(path.sep).join('/')

/** Whether a file is in the folder. */
export function isWithin(folder: string, file: string, path: typeof nodePath = nodePath) {
	const relative = path.relative(folder, file)
	// Another drive on Windows gives an absolute path
	return !relative.startsWith('..') && !path.isAbsolute(relative)
}

/** Imports a file of a folder, by a path Vite reads on every system. */
export const importLine = (folder: string, file: string, path: typeof nodePath = nodePath) =>
	`import ${JSON.stringify(path.join(folder, file).split(path.sep).join('/'))}\n`
