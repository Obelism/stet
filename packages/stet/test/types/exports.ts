import {
	createSourceFetch,
	type ImageOptions,
	type ImageSource,
	type PageCache,
	type SourceFetchOptions,
} from '../../src/index.ts'

export const life = {
	maxAge: 1,
	swr: 1,
	staleIfError: 1,
	searchParams: ['page'],
} satisfies PageCache

// @ts-expect-error a function, which a `pageCache` can't hold
export const matched = { maxAge: 1, swr: 1, match: () => true } satisfies PageCache
// @ts-expect-error likewise
export const unbounded = { maxAge: 1, swr: 1, uncachedParams: () => true } satisfies PageCache
// @ts-expect-error `swr` is required
export const half = { maxAge: 1 } satisfies PageCache

const options: SourceFetchOptions = { name: 'shop', fetch, readBudget: () => null }
export const shop = createSourceFetch(options)

export const source: ImageSource = { host: 'a.example', load: ({ url }) => url.href }
export const images: ImageOptions = { sources: [source] }
