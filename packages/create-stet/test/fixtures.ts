// Small apps to adopt, written to a folder.
import { mkdir, lstat, readdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { adopt } from '../src/adopt.ts'

export type Files = Record<string, string>

export async function write(folder: string, files: Files) {
	for (const [path, content] of Object.entries(files)) {
		await mkdir(dirname(join(folder, path)), { recursive: true })
		await writeFile(join(folder, path), content)
	}
}

const vite = pathToFileURL(createRequire(import.meta.url).resolve('vite')).href

/** Installed packages that only have their version, and Vite's parser. */
export function installed(versions: Record<string, string> = {}): Files {
	const all = {
		waku: '1.0.0-rc.8',
		react: '19.3.1',
		'react-dom': '19.3.1',
		'react-server-dom-webpack': '19.3.1',
		vite: '8.4.6',
		...versions,
	}
	return Object.fromEntries(
		Object.entries(all).flatMap(([name, version]) => [
			[
				`node_modules/${name}/package.json`,
				JSON.stringify({ name, version, type: 'module', exports: { '.': './index.js' } }),
			],
			[
				`node_modules/${name}/index.js`,
				name === 'vite' ? `export { parseSync } from ${JSON.stringify(vite)}\n` : '',
			],
		]),
	)
}

export const manifest = (more: object = {}) =>
	`${JSON.stringify(
		{
			name: 'my-app',
			private: true,
			type: 'module',
			scripts: { dev: 'waku dev', build: 'waku build' },
			dependencies: {
				react: '~19.3.1',
				'react-dom': '~19.3.1',
				'react-server-dom-webpack': '~19.3.1',
				waku: '1.0.0-rc.8',
			},
			...more,
		},
		null,
		'\t',
	)}\n`

export const PAGES: Files = {
	'src/pages/index.tsx': `export default function Home() {
	return <h1>Home</h1>
}
`,
	'src/pages/account.tsx': `import { getRequest } from 'waku/router/server'

export default function Account() {
	return <p>{getRequest().headers.get('cookie')}</p>
}

export const getConfig = async () => ({ render: 'dynamic' }) as const
`,
	'src/pages/news.tsx': `export default function News() {
	return <h1>News</h1>
}

export const getConfig = async () => ({ render: 'dynamic' }) as const
`,
}

export const plain = (): Files => ({
	'package.json': manifest(),
	...PAGES,
})

/** Set up as Waku's docs have it, with plugins of its own. */
export const onCloudflare = (): Files => ({
	'package.json': manifest({
		scripts: { build: 'waku build', deploy: 'waku build && wrangler deploy' },
		devDependencies: { '@cloudflare/vite-plugin': '^1.72.4', wrangler: '^4.177.0', vite: '^8.0.0' },
	}),
	'waku.config.ts': `import { cloudflare } from '@cloudflare/vite-plugin'
import { defineConfig } from 'waku/config'

import { banner } from './banner.ts'

export default defineConfig({
	vite: {
		// Kept as it is
		define: { __BUILT__: '1' },
		plugins: [
			banner(),
			cloudflare({
				viteEnvironment: { name: 'rsc', childEnvironments: ['ssr'] },
				inspectorPort: false,
			}),
		],
	},
})
`,
	'banner.ts': `export const banner = () => ({ name: 'banner' })
`,
	'wrangler.jsonc': `{
	// The name of the Worker
	"name": "my-app",
	"main": "./src/waku.server", // Waku wrote this
	"compatibility_date": "2026-12-26",
	"compatibility_flags": ["nodejs_als"],
	"vars": {
		"API_TOKEN": "hunter2",
	},
}
`,
	...PAGES,
})

export const APPS = { plain, onCloudflare }

export function recorder() {
	const out: string[] = []
	const err: string[] = []
	return {
		log: (text: string) => void out.push(text),
		error: (text: string) => void err.push(text),
		text: () => out.join('\n'),
		errors: () => err.join('\n'),
	}
}

/** What `adopt --dry-run` prints. */
export async function dryRun(root: string, options: Omit<Parameters<typeof adopt>[1], 'output'>) {
	const output = recorder()
	await adopt(root, { ...options, dryRun: true, output })
	return output.text()
}

/** Every file with its content and time of change. */
export async function snapshot(folder: string) {
	const entries = await readdir(folder, { recursive: true, withFileTypes: true })
	return Promise.all(
		entries
			.map((entry) => join(entry.parentPath, entry.name))
			.sort()
			.map(async (path) => {
				const info = await lstat(path)
				return [
					relative(folder, path),
					info.mtimeMs,
					info.isFile() ? await readFile(path, 'utf8') : '',
				]
			}),
	)
}
