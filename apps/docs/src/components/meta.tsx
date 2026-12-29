import { FULL_NAME, ORIGIN } from '../site.ts'

const IMAGE_ALT = 'Obelism Stet: Waku on Cloudflare. Fast pages, and data that survives a deploy.'

export function Meta({
	title,
	description,
	path,
	noindex,
}: {
	title: string
	description: string
	/** Left out for a page that has no address of its own. */
	path?: string
	noindex?: boolean
}) {
	const url = ORIGIN && path ? ORIGIN + path : undefined
	return (
		<>
			<title>{title}</title>
			<meta name="description" content={description} />
			<meta property="og:title" content={title} />
			<meta property="og:description" content={description} />
			<meta property="og:type" content="website" />
			<meta property="og:site_name" content={FULL_NAME} />
			{url && <meta property="og:url" content={url} />}
			{url && <link rel="canonical" href={url} />}
			{url && (
				<>
					<meta property="og:image" content={`${ORIGIN}/og.png`} />
					<meta property="og:image:width" content="1200" />
					<meta property="og:image:height" content="630" />
					<meta property="og:image:alt" content={IMAGE_ALT} />
					<meta name="twitter:card" content="summary_large_image" />
				</>
			)}
			{(noindex || !url) && <meta name="robots" content="noindex" />}
		</>
	)
}
