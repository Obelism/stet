import type { DocRow, DocSource, Home } from './cms/views.ts'
import { FULL_NAME, PACKAGE } from './site.ts'

const head = ({ description }: Home) =>
	`# ${FULL_NAME}\n\n> ${description} npm package: ${PACKAGE}.\n`

/** The index of https://llmstxt.org. Links are relative without an origin. */
export function llmsIndex(origin: string, home: Home, docs: DocRow[]) {
	const links = docs.map(
		({ slug, title, description }) => `- [${title}](${origin}/docs/${slug}): ${description}`,
	)
	return `${head(home)}\n## Docs\n\n${links.join('\n')}\n\n## Optional\n\n- [Everything as one file](${origin}/llms-full.txt)\n`
}

export function llmsFull(origin: string, home: Home, docs: DocSource[]) {
	const pages = docs.map(({ title, description, markdown }) => {
		// Read away from the site, so its own links need the address
		const linked = markdown.trim().replaceAll('](/', `](${origin}/`)
		return `# ${title}\n\n${description}\n\n${linked}`
	})
	return `${head(home)}\n${pages.join('\n\n')}\n`
}
