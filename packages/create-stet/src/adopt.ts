// `adopt`: shows what an existing Waku app needs to use Stet.

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { find } from './adopt-find.ts'
import { onStet, plan, setupOf } from './adopt-plan.ts'
import { format } from './adopt-print.ts'
import type { CloudflarePlugin, Versions } from './scaffold.ts'

/** @returns What to print. */
export async function adopt(
	root: string,
	{
		cloudflare,
		versions,
		templates,
		ask,
	}: {
		cloudflare?: CloudflarePlugin
		versions: Record<CloudflarePlugin, Versions>
		templates: string
		/** Which setup an app without one gets. */
		ask?: () => Promise<CloudflarePlugin>
	},
) {
	const found = await find(root)
	if (onStet(found)) {
		return `${found.wakuConfig!.path} already uses Stet, so there is nothing to do here. \`npx @obelism/stet config\` shows what it adds.`
	}
	const existing = setupOf(found)
	if (existing && cloudflare) {
		throw new Error(
			`This app keeps its own Cloudflare setup (${found.cloudflare!.path}). Leave --cloudflare out.`,
		)
	}
	const setup = existing ?? cloudflare ?? (await ask?.())
	const result = plan(found, {
		cloudflare: setup,
		versions,
		templates: {
			1: await readFile(join(templates, 'template/wrangler.jsonc'), 'utf8'),
			2: await readFile(join(templates, 'template-cf/cloudflare.config.ts'), 'utf8'),
		},
	})
	return format(result, found.parse)
}
