import type { DocRow, DocSource, Home } from './cms/views.ts'
import { FULL_NAME, PACKAGE } from './site.ts'

const head = ({ description }: Home) =>
	`# ${FULL_NAME}\n\n> ${description} npm package: ${PACKAGE}.\n`

const listed = <Doc extends DocRow>(docs: Doc[]) => docs.filter((doc) => !doc.noindex)

/** The index of https://llmstxt.org. Links are relative without an origin. */
export function llmsIndex(origin: string, home: Home, docs: DocRow[]) {
	const links = listed(docs).map(
		({ slug, title, description }) => `- [${title}](${origin}/docs/${slug}.md): ${description}`,
	)
	return `${head(home)}\n## Docs\n\n${links.join('\n')}\n\n## Optional\n\n- [Everything as one file](${origin}/llms-full.txt)\n`
}

export function docMarkdown(origin: string, { title, description, markdown }: DocSource) {
	// Read away from the site, so its own links need the address
	const linked = markdown.trim().replaceAll('](/', `](${origin}/`)
	return `# ${title}\n\n${description}\n\n${linked}`
}

export function llmsFull(origin: string, home: Home, docs: DocSource[]) {
	const pages = listed(docs).map((doc) => docMarkdown(origin, doc))
	return `${head(home)}\n${pages.join('\n\n')}\n`
}
