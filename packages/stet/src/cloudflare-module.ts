// The app's `@cloudflare/vite-plugin`, which an `import` here would not find in a
// workspace with two versions.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { packageFile, pluginMajor } from './plugin-version.ts'

// Refuses a version that is not supported before it is loaded
pluginMajor()
const file = packageFile('@cloudflare/vite-plugin')!
const { exports } = JSON.parse(readFileSync(file, 'utf8')) as {
	exports: { '.': { import: string } }
}

// Not `require`: version 1 has a top-level await
export const { cloudflare } = (await import(
	/* @vite-ignore */ pathToFileURL(join(dirname(file), exports['.'].import)).href
)) as typeof import('@cloudflare/vite-plugin')
