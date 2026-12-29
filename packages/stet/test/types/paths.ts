import type { PagePolicies } from '../../src/routes.ts'

// As Waku's `pages.gen.ts` does
declare module 'waku/router' {
	interface CreatePagesConfig {
		pages: { path: '/'; render: 'static' } | { path: '/products/[handle]'; render: 'dynamic' }
	}
}

const life = { maxAge: 1, swr: 1 }

export const known: PagePolicies = { '/products/[handle]': life }
// @ts-expect-error a typo
export const typo: PagePolicies = { '/products/[handel]': life }
// @ts-expect-error a static page
export const prerendered: PagePolicies = { '/': life }
export const matched: PagePolicies = {
	'/products/[handle]': { ...life, match: (path) => path.startsWith('/products/') },
}
