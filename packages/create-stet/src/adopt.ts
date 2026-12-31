// `adopt`: shows what an existing Waku app needs to use Stet, and applies it.

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { apply, buildCommand, refusals, run, type Output, type Runner } from './adopt-apply.ts'
import { find } from './adopt-find.ts'
import { docs } from './adopt-notes.ts'
import { onStet, plan, Refusal, setupOf, type Options } from './adopt-plan.ts'
import { format, formatReasons, quote } from './adopt-print.ts'
import type { CloudflarePlugin, Versions } from './scaffold.ts'

function planned(found: Parameters<typeof plan>[0], options: Options) {
	try {
		return plan(found, options)
	} catch (error) {
		if (!(error instanceof Refusal)) {
			throw error
		}
		const [first] = error.message.split('\n')
		throw new Error([first, formatReasons(error.reasons)].join('\n'), { cause: error })
	}
}

const byHand = `By hand: ${docs('1-install')}`

/** @returns The exit code. */
export async function adopt(
	root: string,
	{
		cloudflare,
		versions,
		templates,
		ask,
		dryRun,
		yes,
		confirm,
		runner = run,
		output = console,
	}: {
		cloudflare?: CloudflarePlugin
		versions: Record<CloudflarePlugin, Versions>
		templates: string
		/** Which setup an app without one gets. */
		ask?: () => Promise<CloudflarePlugin>
		dryRun?: boolean
		/** Apply without asking. */
		yes?: boolean
		/** Asks whether to apply. Not there without a terminal. */
		confirm?: () => Promise<boolean>
		runner?: Runner
		output?: Output
	},
) {
	const { log, error } = output
	const found = await find(root)
	if (onStet(found)) {
		log(
			`${found.wakuConfig!.path} already uses Stet, so there is nothing to do here. \`npx @obelism/stet config\` shows what it adds.`,
		)
		return 0
	}
	const existing = setupOf(found)
	if (existing && cloudflare) {
		throw new Error(
			`This app keeps its own Cloudflare setup (${found.cloudflare!.path}). Leave --cloudflare out.`,
		)
	}
	const setup = existing ?? cloudflare ?? (yes ? undefined : await ask?.())
	const result = planned(found, {
		cloudflare: setup,
		versions,
		templates: {
			1: await readFile(join(templates, 'template/wrangler.jsonc'), 'utf8'),
			2: await readFile(join(templates, 'template-cf/cloudflare.config.ts'), 'utf8'),
		},
	})
	log(format(result, found.parse))
	if (dryRun) {
		log(`\nNothing was changed. ${byHand}`)
		return 0
	}
	if (!result.steps.length) {
		log(`\nThere is nothing to apply: the rest is for you. ${byHand}`)
		return 0
	}
	if (!yes && !confirm) {
		log(
			`\nNothing was changed, as there is no terminal to ask on. To apply this, commit your work and add --yes (after -- with npm create). ${byHand}`,
		)
		return 0
	}
	const reasons = await refusals(root, found, result)
	if (reasons.length) {
		error(`\nNothing was changed, as this can't be applied yet:\n${formatReasons(reasons)}`)
		return 1
	}
	const build = result.notes.some((note) => note.blocks)
		? 'It does not build, as there is something for you to do first.'
		: `Then it runs ${buildCommand(found).command.map(quote).join(' ')}.`
	log(`\n${build}`)
	if (!yes && !(await confirm!())) {
		log('Nothing was changed.')
		return 0
	}
	return apply(root, found, result, { run: runner, log, error })
}
