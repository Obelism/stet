// The versions an app gets, taken from what the packages here are built with.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import type { Versions } from '../src/scaffold.ts'

type Manifest = {
	name: string
	version: string
	peerDependencies: Record<string, string>
	devDependencies: Record<string, string>
}
const read = (path: string) =>
	JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8')) as Manifest

export function versions(): Versions {
	const stet = read('../../stet/package.json')
	const root = read('../../../package.json')
	const { '@cloudflare/vite-plugin': _, ...peers } = stet.peerDependencies
	return {
		dependencies: {
			[stet.name]: `^${stet.version}`,
			...peers,
			// Released with React
			'react-server-dom-webpack': peers.react!,
		},
		devDependencies: {
			// Not the peer range: new apps are on version 1
			'@cloudflare/vite-plugin': stet.devDependencies['@cloudflare/vite-plugin']!,
			'@types/node': root.devDependencies['@types/node']!,
			'@types/react': stet.devDependencies['@types/react']!,
			'@types/react-dom': stet.devDependencies['@types/react-dom']!,
			typescript: root.devDependencies.typescript!,
			wrangler: root.devDependencies.wrangler!,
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
