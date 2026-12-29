import { admin, mutate, storefront } from './shopify.ts'

export async function product(handle: string) {
	const { found } = await admin<{ found: AdminProduct }>(
		`query($handle: String!) {
			found: productByIdentifier(identifier: { handle: $handle }) {
				id
				handle
				variants(first: 50) { nodes { id price } }
			}
		}`,
		{ handle },
	)
	return found
}

export interface AdminProduct {
	id: string
	handle: string
	variants: { nodes: Array<{ id: string; price: string }> }
}

export const cheapest = ({ variants }: AdminProduct) =>
	variants.nodes.toSorted((a, b) => Number(a.price) - Number(b.price))[0]!

/** Up or down by one, so the price stays near where it started. */
export const nextPrice = (price: string) => Number(price) + (Number(price) % 2 ? 1 : -1)

export const updateVariants = (handle: string, id: string, what: string, variants: object[]) =>
	mutate(
		`${handle}: ${what}`,
		`mutation($id: ID!, $variants: [ProductVariantsBulkInput!]!) {
			productVariantsBulkUpdate(productId: $id, variants: $variants) { userErrors { message } }
		}`,
		{ id, variants },
	)

export async function live(handle: string) {
	const { product: found } = await storefront<{
		product: {
			availableForSale: boolean
			priceRange: { minVariantPrice: { amount: string } }
		} | null
	}>(
		`query($handle: String!) {
			product(handle: $handle) { availableForSale priceRange { minVariantPrice { amount } } }
		}`,
		{ handle },
	)
	return found
}

export async function liveMembers(handle: string) {
	const { collection: found } = await storefront<{
		collection: { products: { nodes: Array<{ handle: string }> } }
	}>(
		`query($handle: String!) {
			collection(handle: $handle) { products(first: 100) { nodes { handle } } }
		}`,
		{ handle },
	)
	return found.products.nodes.map((node) => node.handle)
}
