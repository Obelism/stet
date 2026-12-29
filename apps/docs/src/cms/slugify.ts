export const slugify = (text: string) =>
	text
		.toLowerCase()
		.replace(/&#?\w+;/g, '')
		.replace(/[^\p{L}\p{N}\s_-]/gu, '')
		.trim()
		.replace(/\s+/g, '-')

/** Ids for one page: none empty, none twice, none that the page itself has. */
export function uniqueIds() {
	const used = new Set(['content', 'on-this-page'])
	return (wanted: string, fallback = 'section') => {
		const base = wanted || fallback
		let id = base
		for (let n = 1; used.has(id); n++) {
			id = `${base}-${n}`
		}
		used.add(id)
		return id
	}
}
