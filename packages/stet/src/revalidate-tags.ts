import { enqueueRevalidation } from './revalidator.ts'
import { encodeTag, isValidTag } from './tags.ts'

/** Returns once the tags are stored, a second or so before they take effect. */
export async function revalidateTags(tags: string[]) {
	const encoded = tags.map(encodeTag)
	const invalid = encoded.findIndex((tag) => !isValidTag(tag))
	if (invalid !== -1) {
		throw new Error('Invalid cache tag: ' + tags[invalid])
	}
	await enqueueRevalidation(encoded)
}
