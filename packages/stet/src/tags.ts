export const MAX_TAGS = 1000
export const MAX_TAGS_PER_PURGE = 100
const MAX_TAG_LENGTH = 1024
const MAX_HEADER_LENGTH = 16 * 1024

// Printable ASCII without space or comma
const VALID_TAG = /^[!-+\--~]+$/
const UNFIT = /[^!-+\--~]+/g

/** Percent-encodes what a Cache-Tag can not hold. Not `%`, so an encoded tag still matches. */
export const encodeTag = (tag: string) =>
	typeof tag === 'string'
		? tag.replace(UNFIT, (part) => encodeURIComponent(part.toWellFormed()))
		: tag

export const isValidTag = (tag: unknown): tag is string =>
	typeof tag === 'string' && tag.length <= MAX_TAG_LENGTH && VALID_TAG.test(tag)

export const tagsFit = (tags: string[]) =>
	tags.length <= MAX_TAGS && tags.every(isValidTag) && tags.join(',').length <= MAX_HEADER_LENGTH

/** Those of one data result, each once. */
export function fittingTags(tags: string[]) {
	const unique = [...new Set(tags)]
	if (!tagsFit(unique)) {
		throw new Error('Tags are invalid or exceed the Cache-Tag limits')
	}
	return unique
}

export function chunkTags(tags: string[], size = MAX_TAGS_PER_PURGE) {
	return Array.from({ length: Math.ceil(tags.length / size) }, (_, i) =>
		tags.slice(i * size, (i + 1) * size),
	)
}
