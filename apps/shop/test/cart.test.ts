import { beforeEach, expect, it, vi } from 'vitest'
import { prepareCheckoutAction } from '@/lib/cart/action'

const { graphql, visitor } = vi.hoisted(() => ({
	graphql: vi.fn(),
	visitor: { cookie: '' },
}))

vi.mock('waku/router/server', () => ({
	getRequest: () =>
		new Request('https://shop.test/RSC/F/action.txt', {
			headers: visitor.cookie ? { cookie: visitor.cookie } : {},
		}),
}))
// Hydrogen itself is real: what it reads the cart from is what is tested
vi.mock('@/lib/shopify/storefront/server', () => ({
	createRequestStorefrontClient: (requestContext: unknown) => ({ graphql, requestContext }),
}))

const checkoutUrl = 'https://store.test/cart/c/abc'

beforeEach(() => {
	graphql.mockReset().mockResolvedValue({
		data: { cart: { id: 'gid://shopify/Cart/abc', checkoutUrl, lines: { nodes: [] } } },
	})
})

it("starts checkout with the visitor's own cart", async () => {
	visitor.cookie = 'other=1; cart=abc'
	expect(await prepareCheckoutAction()).toEqual({ checkoutUrl })
	expect(JSON.stringify(graphql.mock.calls)).toContain('gid://shopify/Cart/abc')
})

it('has no checkout without a cart', async () => {
	visitor.cookie = ''
	expect(await prepareCheckoutAction()).toEqual({ checkoutUrl: null })
	expect(graphql).not.toHaveBeenCalled()
})
