import { defineData } from "@obelism/stet";
import type { ProductRecommendationIntent } from "@shopify/hydrogen/storefront-api-types";

import { collectionTags, SHOPIFY_MAX_AGE, tag } from "@/lib/cache";
import type { CommerceLocale } from "@/lib/config/types";
import type { ProductCard, ProductDetails } from "@/lib/product/types";
import { getNumericShopifyId } from "@/lib/shopify/id/server";
import {
  fetchCatalogProducts,
  fetchProduct,
  fetchProductRecommendations,
  fetchProductsByIds,
} from "@/lib/shopify/operations/products/server";

export function productTags(products: Array<{ id: string }>): string[] {
  return products.flatMap((product) => {
    const numericId = getNumericShopifyId(product.id);
    return numericId ? [`product-${numericId}`] : [];
  });
}

/** A product's `updatedAt` moves on price and stock changes, and old answers carry the old one. */
export function productVersions(products: Array<{ id: string; updatedAt: string }>) {
  return Object.fromEntries(
    products.flatMap((product) => {
      const numericId = getNumericShopifyId(product.id);
      return numericId ? [[`product-${numericId}`, product.updatedAt]] : [];
    }),
  );
}

export const getProduct = defineData({
  name: "product",
  version: 3,
  maxAge: SHOPIFY_MAX_AGE,
  tags: (
    product: ProductDetails | undefined,
    params: { handle: string; locale?: CommerceLocale },
  ) => [
    "products",
    tag("product", params.handle),
    ...productTags(product ? [product] : []),
    // The series link renders the collection's title, so a collection webhook must refresh the page.
    ...collectionTags(product?.collection ? [product.collection] : []),
  ],
  versions: (product: ProductDetails | undefined) => productVersions(product ? [product] : []),
  load: fetchProduct,
});

// Cursor-paginated browse reads stay uncached in lib/collections/server.ts; this serves fixed grids only.
export const getCatalogProducts = defineData({
  name: "catalog-products",
  maxAge: SHOPIFY_MAX_AGE,
  tags: (products: ProductCard[]) => ["products", "products-index", ...productTags(products)],
  versions: (products: ProductCard[]) => productVersions(products),
  load: (limit: number) => fetchCatalogProducts({ limit }),
});

export const getProductRecommendations = defineData({
  name: "product-recommendations",
  version: 2,
  maxAge: SHOPIFY_MAX_AGE,
  tags: (
    products: ProductCard[],
    params: { handle: string; intent: ProductRecommendationIntent; locale?: CommerceLocale },
  ) => ["products", tag("recommendations", params.handle), ...productTags(products)],
  versions: (products: ProductCard[]) => productVersions(products),
  load: fetchProductRecommendations,
});

export const getProductsByIds = defineData({
  name: "products-by-ids",
  version: 2,
  maxAge: SHOPIFY_MAX_AGE,
  // `products-index`, so a product that is published again comes back.
  tags: (products: ProductCard[]) => ["products", "products-index", ...productTags(products)],
  versions: (products: ProductCard[]) => productVersions(products),
  load: (ids: string[]) => fetchProductsByIds({ ids }),
});
