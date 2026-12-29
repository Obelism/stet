import type { PagePolicies } from '@obelism/stet'
import { SORT_VALUES } from '@/lib/collections'

// The catalog's options. Another value, a new one too, renders uncached
const OPTIONS: Record<string, string[]> = {
	Frame: ['None', 'Black oak', 'Natural oak'],
	Paper: ['Matte fine art', 'Baryta'],
	Size: ['Small, 40 cm', 'Medium, 60 cm', 'Large, 90 cm'],
}

// Webhooks purge these. The short life is for Content, which has no webhook here
const life = { maxAge: 300, swr: 86_400 }

export const pages: PagePolicies = {
	'/': life,
	'/collections': life,
	'/collections/[handle]': {
		...life,
		searchParams: ['sort_by'],
		// Price ranges, filter combinations and cursors are unbounded, and so is a
		// made up sort order
		uncachedParams: (name, value) =>
			name.startsWith('filter.') ||
			name === 'cursor' ||
			(name === 'sort_by' && !(SORT_VALUES as readonly string[]).includes(value)),
	},
	'/products/[handle]': {
		...life,
		searchParams: Object.keys(OPTIONS),
		// Or every made up value would be an entry of its own
		uncachedParams: (name, value) =>
			Object.hasOwn(OPTIONS, name) && !OPTIONS[name]!.includes(value),
	},
}
