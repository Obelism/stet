#!/usr/bin/env node
import { loadConfigFromFile } from 'vite'
import { configFile, parseCommand, report } from './report.ts'

try {
	const { env } = parseCommand(process.argv.slice(2))
	const root = process.cwd()
	const loaded = await loadConfigFromFile(
		{ command: 'build', mode: 'production' },
		configFile(root),
		root,
		'silent',
	)
	const { text, errors } = await report(
		root,
		loaded?.config ?? {},
		env ?? process.env.CLOUDFLARE_ENV,
	)
	console.log(text)
	if (errors.length) {
		console.error(`\n${errors.join('\n\n')}`)
		process.exit(1)
	}
} catch (error) {
	console.error(error instanceof Error ? error.message : error)
	process.exit(1)
}
