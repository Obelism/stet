// Crawling stays allowed: a crawler has to read a page to see its `noindex`
export function robots(origin: string) {
	const lines = ['User-agent: *', 'Allow: /']
	// `Sitemap` takes an absolute URL only
	if (origin) {
		lines.push(`Sitemap: ${origin}/sitemap.xml`)
	}
	return lines.join('\n') + '\n'
}
