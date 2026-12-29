/** Without an origin there is no address to list. */
export function sitemap(origin: string, entries: { path: string; changedAt?: number }[]) {
	const urls = (origin ? entries : []).map(({ path, changedAt }) => {
		const lastmod = changedAt ? `<lastmod>${new Date(changedAt).toISOString()}</lastmod>` : ''
		return `<url><loc>${origin}${path}</loc>${lastmod}</url>`
	})
	return [
		'<?xml version="1.0" encoding="UTF-8"?>',
		'<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
		...urls,
		'</urlset>',
		'',
	].join('\n')
}
