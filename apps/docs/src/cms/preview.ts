// Drafts, for a request that brings a token of its own: the canvas gives each
// frame a `cms_token`. The site stores none, and nothing here is cached.
import { ContentApiError, ContentClient, PREVIEW_PARAMS } from '@obelism/content'
import { env } from 'cloudflare:workers'
import { contentEnvironment } from './delivery.ts'
import { clientReader, type Reader } from './reader.ts'

// Preview, site and canvas tokens: the kinds that read drafts
const DRAFT_TOKEN = /^cms_[psv]_[A-Za-z0-9]{20,100}$/

/**
 * Not `readPreviewParams`, which also wants `cms_preview`: the token decides.
 * Anything else in its place is no preview.
 */
export function previewToken(query: URLSearchParams) {
	const token = query.get(PREVIEW_PARAMS.token)
	return token && DRAFT_TOKEN.test(token) ? token : null
}

export const draftReader = (token: string): Reader =>
	clientReader(
		new ContentClient({
			token,
			// A token made for someone else's space reads nothing
			space: env.CONTENT_SPACE_ID,
			environment: contentEnvironment(),
			init: { cache: 'no-store' },
		}),
	)

/** A token that ran out, or was made up, shows what is published. */
export async function orPublished<T>(draft: () => Promise<T>, published: () => Promise<T>) {
	try {
		return await draft()
	} catch (error) {
		if (!(error instanceof ContentApiError && error.status === 401)) {
			throw error
		}
		console.warn({ message: 'Content refused the draft token', body: error.body })
		return published()
	}
}
