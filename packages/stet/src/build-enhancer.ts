// Waku's Cloudflare build enhancer, for the Build Output of
// `@cloudflare/vite-plugin` 2. Waku's own writes a Wrangler config of its own,
// and hands the static build its token through that of version 1.
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

export const OUTPUT_DIR = '.cloudflare/output/v1/workers/default'
export const OUTPUT_CONFIG = `${OUTPUT_DIR}/worker.config.json`

type Options = { buildTokenVar: string; buildToken?: string }
type Build<Utils> = (utils: Utils, options: Options) => Promise<void>

export default async function buildEnhancer<Utils>(build: Build<Utils>): Promise<Build<Utils>> {
	return async (utils, options) => {
		const file = resolve(OUTPUT_CONFIG)
		if (!existsSync(file)) {
			throw new Error(`[stet] ${OUTPUT_CONFIG} is not there for the static build.`)
		}
		const original = readFileSync(file, 'utf8')
		const config = JSON.parse(original) as { env?: Record<string, object> }
		if (config.env?.[options.buildTokenVar]) {
			throw new Error(`${options.buildTokenVar} is reserved for the static build`)
		}
		const buildToken = randomBytes(16).toString('hex')
		const env = { ...config.env, [options.buildTokenVar]: { type: 'text', value: buildToken } }
		writeFileSync(file, JSON.stringify({ ...config, env }))
		try {
			await build(utils, { ...options, buildToken })
		} finally {
			writeFileSync(file, original)
		}
	}
}
