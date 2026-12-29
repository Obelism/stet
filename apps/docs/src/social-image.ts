import manifest from './og.gen.json' with { type: 'json' }
import { FULL_NAME } from './site.ts'

export type SocialImage = { path: string; alt: string }

export const DEFAULT_IMAGE: SocialImage = {
	path: '/og.png',
	alt: 'Obelism Stet: Waku on Cloudflare. Fast pages, and data that survives a deploy.',
}

/** A docs page's own image, unless it shows another title than the page now has. */
export const socialImage = (slug: string, title: string): SocialImage =>
	new Map(Object.entries(manifest)).get(slug) === title
		? { path: `/og/${slug}.png`, alt: `${FULL_NAME}: ${title}` }
		: DEFAULT_IMAGE
