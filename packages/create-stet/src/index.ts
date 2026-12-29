#!/usr/bin/env node
import { readFile } from 'node:fs/promises'
import { createInterface } from 'node:readline/promises'
import { fileURLToPath } from 'node:url'
import {
	destination,
	nextSteps,
	packageManager,
	parseArguments,
	scaffold,
	USAGE,
	type Versions,
} from './scaffold.ts'

try {
	const options = parseArguments(process.argv.slice(2))
	let { name } = options
	if (!name) {
		if (!process.stdin.isTTY) {
			throw new Error(USAGE)
		}
		const prompt = createInterface({ input: process.stdin, output: process.stdout })
		name = (await prompt.question('Name of the app: ')).trim()
		prompt.close()
	}
	const versions = JSON.parse(
		await readFile(new URL('./versions.json', import.meta.url), 'utf8'),
	) as Versions
	const app = destination(name, process.cwd())
	await scaffold(app.target, app.name, {
		isStatic: options.isStatic,
		versions,
		templates: fileURLToPath(new URL('..', import.meta.url)),
	})
	console.log(nextSteps(app.name, packageManager(process.env.npm_config_user_agent), app.here))
} catch (error) {
	console.error(error instanceof Error ? error.message : error)
	process.exit(1)
}
