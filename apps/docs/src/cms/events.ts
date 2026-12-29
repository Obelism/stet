import type { WebhookEvent } from '@obelism/content/webhooks'

type EntryRef = { contentType: string | null; path: string | null }

/** The tags of `data/content.ts` that an event makes stale. */
function entryTags({ contentType, path }: EntryRef, previousPath?: string | null) {
	if (contentType === 'page' && path === 'home') {
		return ['home']
	}
	if (contentType === 'docsPage') {
		const docs = [path, previousPath].flatMap((each) => {
			const slug = each?.split('/')[1]
			return slug ? [`doc:${slug}`] : []
		})
		return ['docs', ...docs]
	}
	// A folder, or a type this code does not know
	return ['content']
}

export function eventTags(event: WebhookEvent): { tags: string[]; gone: string[] } {
	switch (event.type) {
		case 'webhook.test':
		case 'entry.review_requested':
		case 'entry.review_closed':
		case 'release.review_requested':
			return { tags: [], gone: [] }
		case 'entry.published':
			return { tags: entryTags(event.data.entry), gone: [] }
		case 'entry.moved':
			return {
				tags: [...entryTags(event.data.entry, event.data.previousPath), 'redirects'],
				gone: [],
			}
		case 'entry.unpublished':
		case 'entry.deleted': {
			const tags = entryTags(event.data.entry)
			// What was taken off the site must not come back from the copy in KV
			// The list of docs is only refreshed: purging it too would leave no sidebar
			// when Content is down. Its copy may name the page a while longer
			return { tags, gone: tags.filter((tag) => tag === 'home' || tag.startsWith('doc:')) }
		}
		default:
			return { tags: ['content'], gone: [] }
	}
}
