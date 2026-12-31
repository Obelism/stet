// The versions an app gets, taken from what the packages here are built with.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import type { CloudflarePlugin, Versions } from '../src/scaffold.ts'

type Manifest = {
	name: string
	version: string
	peerDependencies: Record<string, string>
	devDependencies: Record<string, string>
}
const read = (path: string) =>
	JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8')) as Manifest

/** What an app on plugin 2 gets, and what `packages/stet/test/plugin-v2.ts` tests. */
export const PLUGIN_V2 = { '@cloudflare/vite-plugin': '2.2.3', cf: '1.4.0' }

export function versions(): Record<CloudflarePlugin, Versions> {
	const stet = read('../../stet/package.json')
	const root = read('../../../package.json')
	const { '@cloudflare/vite-plugin': _, ...peers } = stet.peerDependencies
	const dependencies = {
		[stet.name]: `^${stet.version}`,
		...peers,
		// Released with React
		'react-server-dom-webpack': peers.react!,
	}
	const types = {
		'@types/node': root.devDependencies['@types/node']!,
		'@types/react': stet.devDependencies['@types/react']!,
		'@types/react-dom': stet.devDependencies['@types/react-dom']!,
		typescript: root.devDependencies.typescript!,
	}
	return {
		1: {
			dependencies,
			devDependencies: {
				// Not the peer range, which also takes version 2
				'@cloudflare/vite-plugin': stet.devDependencies['@cloudflare/vite-plugin']!,
				...types,
				wrangler: root.devDependencies.wrangler!,
			},
		},
		2: {
			dependencies,
			devDependencies: {
				'@cloudflare/vite-plugin': `^${PLUGIN_V2['@cloudflare/vite-plugin']}`,
				...types,
				cf: `^${PLUGIN_V2.cf}`,
			},
		},
	}
}

if (import.meta.main) {
	mkdirSync(new URL('../dist', import.meta.url), { recursive: true })
	writeFileSync(
		new URL('../dist/versions.json', import.meta.url),
		`${JSON.stringify(versions(), null, '\t')}\n`,
	)
}
