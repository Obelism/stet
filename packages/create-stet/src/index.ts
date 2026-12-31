#!/usr/bin/env node
import { readFile } from 'node:fs/promises'
import { createInterface } from 'node:readline/promises'
import { fileURLToPath } from 'node:url'
import { adopt } from './adopt.ts'
import { select, SETUPS } from './menu.ts'
import {
	assertEmpty,
	destination,
	nextSteps,
	packageManager,
	parseArguments,
	scaffold,
	USAGE,
	type CloudflarePlugin,
	type Versions,
} from './scaffold.ts'

try {
	const options = parseArguments(process.argv.slice(2))
	const versions = JSON.parse(
		await readFile(new URL('./versions.json', import.meta.url), 'utf8'),
	) as Record<CloudflarePlugin, Versions>
	const templates = fileURLToPath(new URL('..', import.meta.url))
	const interactive = process.stdin.isTTY && process.stdout.isTTY
	const askSetup = async () => {
		const chosen = await select('Which Cloudflare setup?', SETUPS, process.stdin, process.stdout)
		if (!chosen) {
			process.exit(130)
		}
		return chosen
	}
	const confirm = async () => {
		const prompt = createInterface({ input: process.stdin, output: process.stdout })
		const answer = await prompt.question('Apply these changes? (y/N) ')
		prompt.close()
		return /^y(es)?$/i.test(answer.trim())
	}
	if (options.adopt) {
		process.exit(
			await adopt(process.cwd(), {
				cloudflare: options.cloudflare,
				versions,
				templates,
				// `npm create … adopt --dry-run` without `--` only reaches npm
				dryRun: options.dryRun || process.env.npm_config_dry_run === 'true',
				yes: options.yes,
				ask: interactive ? askSetup : undefined,
				confirm: interactive ? confirm : undefined,
			}),
		)
	}
	let { name } = options
	if (!name) {
		if (!process.stdin.isTTY) {
			throw new Error(USAGE)
		}
		const prompt = createInterface({ input: process.stdin, output: process.stdout })
		name = (await prompt.question('Name of the app: ')).trim()
		prompt.close()
	}
	const app = destination(name, process.cwd())
	let { cloudflare } = options
	if (!cloudflare && interactive) {
		// Before the question, so that nobody answers it for nothing
		await assertEmpty(app.target, app.name)
		cloudflare = await askSetup()
	}
	await scaffold(app.target, app.name, {
		isStatic: options.isStatic,
		cloudflare: cloudflare ?? 1,
		versions,
		templates,
	})
	console.log(nextSteps(app.name, packageManager(process.env.npm_config_user_agent), app.here))
} catch (error) {
	// Ctrl+C or Ctrl+D at the name
	if (error instanceof Error && error.name === 'AbortError') {
		process.exit(130)
	}
	console.error(error instanceof Error ? error.message : error)
	process.exit(1)
}
