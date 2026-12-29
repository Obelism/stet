/** Without an origin there is no address to list. */
export function sitemap(origin: string, paths: string[]) {
	const urls = origin ? paths.map((path) => `<url><loc>${origin}${path}</loc></url>`) : []
	return [
		'<?xml version="1.0" encoding="UTF-8"?>',
		'<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
		...urls,
		'</urlset>',
		'',
	].join('\n')
}
