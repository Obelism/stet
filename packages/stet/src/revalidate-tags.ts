import { enqueueRevalidation } from './revalidator.ts'
import { encodeTag, isValidTag } from './tags.ts'

/** The tags as a Cache-Tag holds them. */
export function encodeTags(tags: string[]) {
	const encoded = tags.map(encodeTag)
	const invalid = encoded.findIndex((tag) => !isValidTag(tag))
	if (invalid !== -1) {
		throw new Error('Invalid cache tag: ' + tags[invalid])
	}
	return encoded
}

/**
 * Refreshes all data and pages with one of these tags. Returns once the tags are
 * stored, a few seconds before they take effect.
 */
export async function revalidateTags(tags: string[]) {
	await enqueueRevalidation(encodeTags(tags))
}
