import { getNumericShopifyId } from "@/lib/shopify/id/server";

// Webhooks invalidate Shopify data, so it lives long
export const SHOPIFY_MAX_AGE = 86_400;
// No content webhook here, so published changes show after this
export const CONTENT_MAX_AGE = 300;

/** Handles may hold characters a cache tag can not. */
export const tag = (kind: string, value: string) => `${kind}-${encodeURIComponent(value)}`;

// Delete payloads carry only the ID and renames only the new handle, so cached reads carry both tags.
export function collectionTags(collections: Array<{ handle: string; id?: string }>): string[] {
  return collections.flatMap((collection) => {
    const numericId = collection.id ? getNumericShopifyId(collection.id) : null;
    return [
      tag("collection", collection.handle),
      ...(numericId ? [`collection-${numericId}`] : []),
    ];
  });
}
