// The docs as published on www, for `content:check` to read
import { rmSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const origin = process.env.DOCS_ORIGIN || 'https://www.obelism.studio'
const file = fileURLToPath(new URL('../.content.json', import.meta.url))

const get = async (path: string) => {
	const url = new URL(path, origin)
	const response = await fetch(url, { signal: AbortSignal.timeout(30_000) })
	if (!response.ok) {
		throw new Error(`${url} answered ${response.status}`)
	}
	return response.text()
}

rmSync(file, { force: true })
// Its links name the public site, whatever serves it
const index = await get('/docs/stet/llms.txt')
const paths = new Set(
	[...index.matchAll(/\]\(https:\/\/www\.obelism\.studio(\/docs\/stet(?:\/[\w-]+)?)\)/g)].map(
		(match) => match[1]!,
	),
)
const pages = await Promise.all(
	[...paths].map(async (path) => {
		const markdown = await get(`${path}.md`)
		if (!markdown.startsWith('# ')) {
			throw new Error(`${path}.md is no Markdown page`)
		}
		return { path, markdown }
	}),
)
writeFileSync(file, JSON.stringify({ origin, pages }))
console.log(`Fetched ${pages.length} docs pages from ${origin}`)
