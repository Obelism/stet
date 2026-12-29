import { defineData } from "@obelism/stet";

import { collectionTags, SHOPIFY_MAX_AGE, tag } from "@/lib/cache";
import { describeCollection, PRODUCTS_PER_PAGE } from "@/lib/collections";
import type {
  BrowseResults,
  BrowseState,
  Collection,
  CollectionWithThumbnail,
} from "@/lib/collections/types";
import type { CommerceLocale } from "@/lib/config/types";
import { productTags, productVersions } from "@/lib/product/server";
import {
  fetchCollection,
  fetchCollectionsListing,
} from "@/lib/shopify/operations/collections/server";
import { fetchCollectionProducts } from "@/lib/shopify/operations/products/server";

export const getCollection = defineData({
  name: "collection",
  maxAge: SHOPIFY_MAX_AGE,
  tags: (
    collection: Collection | undefined,
    params: { handle: string; locale?: CommerceLocale },
  ) => [
    "collections",
    tag("collection", params.handle),
    ...collectionTags(collection ? [collection] : []),
  ],
  load: fetchCollection,
});

export const getCollectionsListing = defineData({
  name: "collections-listing",
  maxAge: SHOPIFY_MAX_AGE,
  tags: (collections: CollectionWithThumbnail[]) => [
    "collections",
    "collections-index",
    ...collectionTags(collections),
    // Thumbnails fall back to product imagery, so product updates must refresh the listing.
    ...productTags(
      collections.flatMap((collection) =>
        collection.thumbnailProductId ? [{ id: collection.thumbnailProductId }] : [],
      ),
    ),
  ],
  load: fetchCollectionsListing,
});

async function loadResults(
  handle: string,
  { dataSearch, filters, sort }: BrowseState,
): Promise<BrowseResults> {
  const { facets, pageInfo, products } = await fetchCollectionProducts({
    collection: handle,
    filters,
    limit: PRODUCTS_PER_PAGE,
    sortKey: sort,
  });
  return {
    dataSearch,
    facets,
    pageInfo,
    products,
    source: { collection: handle, type: "collection" },
  };
}

// Unfiltered views only, one entry per sort order. A product that newly joins a collection is in none
// of the tags of its products, so `products-index` covers that. Search & Discovery edits send no
// webhook, and appear once a product or collection webhook refreshes this.
export const getCollectionResults = defineData({
  name: "collection-results",
  version: 2,
  maxAge: SHOPIFY_MAX_AGE,
  tags: (result: BrowseResults, { handle }: { handle: string; state: BrowseState }) => [
    "collections",
    tag("collection", handle),
    "products-index",
    ...productTags(result.products),
  ],
  versions: (result: BrowseResults) => productVersions(result.products),
  load: ({ handle, state }) => loadResults(handle, state),
});

// Filtered views stay live: price ranges and filter combinations are unbounded.
export function fetchCollectionResults({
  handle,
  state,
}: {
  handle: string;
  state: BrowseState;
}): Promise<BrowseResults> {
  return loadResults(handle, state);
}

export function getCollectionMetadata(collection: Collection) {
  return { title: collection.seo.title, description: describeCollection(collection) };
}
