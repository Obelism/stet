import type { PageProps } from 'waku/router'
import { requestNotFound } from 'waku/router/server'

import styles from '@/app/products/[handle]/page.module.css'
import { PrintStory } from '@/components/cms/cms-stories'
import { ProductDetailSection } from '@/components/product-detail/product-detail-section'
import { RecentlyViewedRecorder } from '@/components/product-detail/recently-viewed'
import { RelatedProductsSection } from '@/components/product/related-products-section'
import { Meta } from '@/components/seo/meta'
import { Container } from '@/components/ui/container'
import { Page } from '@/components/ui/page'
import { Sections } from '@/components/ui/sections'
import { shopConfig } from '@/lib/config'
import {
	defaultSelectedOptions,
	findListedVariant,
	findLoadedVariant,
	hasColorImagePartitioning,
	parseSelectedOptions,
	toSelectedOptionList,
} from '@/lib/product'
import { getProduct } from '@/lib/product/server'
import type { ProductDetails, ProductVariant } from '@/lib/product/types'
import { fetchProductVariant } from '@/lib/shopify/operations/products/server'

async function resolveVariant(
	product: ProductDetails,
	urlOptions: Record<string, string>,
): Promise<ProductVariant | undefined> {
	if (Object.keys(urlOptions).length === 0) return product.defaultVariant
	const selectedOptions = { ...defaultSelectedOptions(product), ...urlOptions }
	// A complete variant list answers any combination the product has, as fresh as the cached product.
	const listedVariant = findListedVariant(product, selectedOptions)
	if (listedVariant) return listedVariant
	// With no variant for sale and one gallery for every variant, the cached product answers the selection; a restock shows once that cache refreshes.
	if (!product.availableForSale && !hasColorImagePartitioning(product.options)) {
		const loadedVariant = findLoadedVariant(product, selectedOptions)
		if (loadedVariant) return loadedVariant
	}
	// Uncached: past 250 variants the list is partial, and Shopify picks the variant for a combination the product lacks.
	return fetchProductVariant({
		handle: product.handle,
		selectedOptions: toSelectedOptionList(selectedOptions),
	})
}

export default async function ProductPage({
	params: { handle },
	query,
}: PageProps<'/products/[handle]'>) {
	const product = await getProduct({ handle })
	if (!product) {
		return requestNotFound()
	}
	const urlOptions = parseSelectedOptions(
		product.options,
		Object.fromEntries(new URLSearchParams(query)),
	)
	const variantPromise = resolveVariant(product, urlOptions)
	return (
		<Page className={styles.page}>
			<Meta
				title={product.seo.title}
				description={product.seo.description}
				image={product.featuredImage?.url}
				url={`/products/${handle}`}
			/>
			<Container className={styles.container}>
				<Sections>
					<RecentlyViewedRecorder
						product={{
							featuredImage: product.featuredImage,
							handle: product.handle,
							id: product.id,
							price: product.price,
							title: product.title,
						}}
					/>
					<ProductDetailSection
						product={product}
						selectedOptionsPromise={Promise.resolve({
							...defaultSelectedOptions(product),
							...urlOptions,
						})}
						variantPromise={variantPromise}
					/>
					<PrintStory productId={product.id} />
					{shopConfig.pdp.relatedProducts.isEnabled ? (
						<RelatedProductsSection handle={handle} limit={4} />
					) : null}
				</Sections>
			</Container>
		</Page>
	)
}

export const getConfig = async () => ({ render: 'dynamic' }) as const
