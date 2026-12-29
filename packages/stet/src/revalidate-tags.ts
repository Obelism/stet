import { enqueueRevalidation } from './revalidator.ts'
import { isValidTag } from './tags.ts'

/** Returns once the tags are stored, a second or so before they take effect. */
export async function revalidateTags(tags: string[]) {
	const invalid = tags.find((tag) => !isValidTag(tag))
	if (invalid !== undefined) {
		throw new Error('Invalid cache tag: ' + invalid)
	}
	await enqueueRevalidation(tags)
}
