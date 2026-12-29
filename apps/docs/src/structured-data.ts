// https://schema.org as JSON-LD
import type { DocRow, Home } from './cms/views.ts'
import { FULL_NAME, GITHUB, NAME, ORIGIN, PACKAGE } from './site.ts'
import type { SocialImage } from './social-image.ts'

const organization = {
	'@type': 'Organization',
	'@id': 'https://obelism.studio/#organization',
	name: 'Obelism',
	url: 'https://obelism.studio',
}
const website = {
	'@type': 'WebSite',
	'@id': `${ORIGIN}/#website`,
	name: FULL_NAME,
	url: `${ORIGIN}/`,
}
const software = {
	'@type': 'SoftwareSourceCode',
	'@id': `${ORIGIN}/#software`,
	name: FULL_NAME,
	url: `${ORIGIN}/`,
}

const ref = (node: { '@id': string }) => ({ '@id': node['@id'] })
const graph = (...nodes: object[]) => ({ '@context': 'https://schema.org', '@graph': nodes })

export function homeData({ description }: Home) {
	return graph(
		{ ...organization, sameAs: 'https://github.com/Obelism' },
		{ ...website, alternateName: NAME, description, publisher: ref(organization) },
		{
			...software,
			alternateName: PACKAGE,
			description,
			codeRepository: GITHUB,
			programmingLanguage: 'TypeScript',
			runtimePlatform: 'Cloudflare Workers',
			license: 'https://opensource.org/license/mit',
			sameAs: `https://www.npmjs.com/package/${PACKAGE}`,
			author: ref(organization),
		},
	)
}

export function docData({ slug, title, description, changedAt }: DocRow, image: SocialImage) {
	const url = `${ORIGIN}/docs/${slug}`
	return graph(
		{
			'@type': 'TechArticle',
			headline: title,
			description,
			url,
			mainEntityOfPage: url,
			image: ORIGIN + image.path,
			inLanguage: 'en',
			dateModified: changedAt ? new Date(changedAt).toISOString() : undefined,
			// Search engines don't follow a reference to another page
			isPartOf: website,
			about: software,
			author: organization,
			publisher: organization,
		},
		{
			'@type': 'BreadcrumbList',
			itemListElement: [
				{ name: FULL_NAME, item: `${ORIGIN}/` },
				{ name: title, item: url },
			].map((item, index) => ({ '@type': 'ListItem', position: index + 1, ...item })),
		},
	)
}
