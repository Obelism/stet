import { ORIGIN } from '../site.ts'

export function JsonLd({ data }: { data: object }) {
	if (!ORIGIN) {
		return null
	}
	// Text from Content must not close the script
	const json = JSON.stringify(data).replaceAll('<', '\\u003c')
	return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: json }} />
}
