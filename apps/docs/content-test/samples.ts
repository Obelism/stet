import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { files } from '../test/blocks.ts'

const repo = fileURLToPath(new URL('../../..', import.meta.url))

/** What the docs tell readers to put in `.dev.vars`. */
const SECRETS = [
	'WEBHOOK_SECRET',
	'ADMIN_TOKEN',
	'DRAFT_TOKEN',
	'SHOPIFY_DOMAIN',
	'SHOPIFY_STOREFRONT_TOKEN',
	'SHOPIFY_WEBHOOK_SECRET',
	'CONTENT_DELIVERY_TOKEN',
	'CONTENT_WEBHOOK_SECRET',
	'SANITY_WEBHOOK_SECRET',
]

// Content is text an editor publishes, and configs run: only source is taken from
// it. No tool here runs source: `typegen` parses it and `tsc` reads it
const SOURCE = /^src\/.+\.tsx?$/

const isSource = (dir: string, file: string) => SOURCE.test(relative(dir, resolve(dir, file)))

/** A page may add bindings to the Wrangler config, in a fragment. */
export const addedBindings = (markdown: string) =>
	/^"ratelimits": [\s\S]*?^\],$/m.exec(markdown)?.[0]

/**
 * Each page's source samples in the app of Getting started. Its configs are this
 * repo's own, never the ones published.
 */
export function typecheckSamples(options: {
	pages: { slug: string; markdown: string }[]
	/** Getting started as this repo has it: the app, its configs included. */
	starter: string
	/** The bindings a page may add, as this repo has them. */
	ratelimits: string
	out: string
}) {
	const { pages, out } = options
	const started = files(options.starter)
	const write = (dir: string, path: string, content: string) => {
		const target = resolve(dir, path)
		mkdirSync(dirname(target), { recursive: true })
		writeFileSync(target, content)
	}
	// The tools get no token of the process that starts them
	const env = Object.fromEntries(
		Object.entries(process.env).filter(([name]) => !name.startsWith('CONTENT_')),
	)
	const failures: string[] = []
	for (const { slug, markdown } of pages) {
		// The directory only decides what a path resolves to
		const own = files(markdown).filter(({ file }) => isSource(out, file))
		const has = (file: string) => own.some((block) => block.file === file)
		const product = 'src/pages/products/[handle].tsx'
		// Its product page reads its own data, which a guide may replace
		const base = started.filter(({ file }) => file !== product || !has('src/data/index.ts'))
		// Two samples of one file are two apps
		const count = (file: string) => own.filter((block) => block.file === file).length
		const variants = Math.max(1, ...own.map(({ file }) => count(file)))
		for (let variant = 0; variant < variants; variant++) {
			const dir = join(out, `${slug}-${variant}`)
			const chosen = own.filter((block) => {
				const same = own.filter(({ file }) => file === block.file)
				return block === same[Math.min(variant, same.length - 1)]
			})
			for (const { file, code } of [...base, ...chosen]) {
				write(dir, file, code)
			}
			// Whether the page asks for them is all that is read from it
			if (options.ratelimits && addedBindings(markdown)) {
				const config = readFileSync(join(dir, 'wrangler.jsonc'), 'utf8')
				write(dir, 'wrangler.jsonc', config.replace('{', `{\n${options.ratelimits}`))
			}
			write(dir, '.dev.vars', SECRETS.map((secret) => `${secret}=x`).join('\n'))
			// As `npm run typecheck` does
			for (const [command, ...args] of [
				['wrangler', 'types'],
				['waku', 'router', 'typegen'],
				['tsc', '--noEmit'],
			]) {
				const bin = join(repo, 'node_modules/.bin', command!)
				const run = spawnSync(bin, args, { cwd: dir, env, encoding: 'utf8' })
				if (run.status !== 0) {
					failures.push(`${slug}-${variant}: ${command}: ${run.stdout}${run.stderr}`)
					break
				}
			}
		}
	}
	return failures
}
