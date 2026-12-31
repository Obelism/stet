// The two versions of `@cloudflare/vite-plugin` read their config and write their
// build in ways of their own.
import { cloudflarePlugins as version1 } from './cloudflare-v1.ts'
import { cloudflarePlugins as version2 } from './cloudflare-v2.ts'
import { pluginMajor } from './plugin-version.ts'

/** A Worker config, as version 2 takes it. */
export type WorkerDefinition = {
	name: string
	compatibilityDate: string
	entrypoint: string
	[key: string]: unknown
}

export type CloudflareOptions = {
	worker?: string | undefined
	/** Paths of Wrangler configs with version 1, Worker configs with version 2. */
	devWorkers: (string | WorkerDefinition)[]
	isStatic: boolean
	remoteBindings?: boolean | undefined
}

export const cloudflarePlugins = (options: CloudflareOptions) =>
	(pluginMajor() === 2 ? version2 : version1)(options) as ReturnType<typeof version1>
