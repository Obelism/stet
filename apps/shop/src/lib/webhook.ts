import { tag } from "@/lib/cache";
import { getNumericShopifyId } from "@/lib/shopify/id/server";

interface Payload {
  admin_graphql_api_id?: string;
  handle?: string;
  id?: number;
}

function numericId(payload: Payload) {
  return payload.admin_graphql_api_id
    ? getNumericShopifyId(payload.admin_graphql_api_id)
    : payload.id;
}

/** The cache tags a Shopify webhook invalidates, by its topic. */
export function shopifyTags(body: unknown, headers: Headers): string[] {
  const topic = headers.get("X-Shopify-Topic") ?? "";
  const payload = (body ?? {}) as Payload;
  const id = numericId(payload);
  const tags: string[] = [];

  if (topic.startsWith("products/")) {
    // Product tags reach every surface showing the product. The index lists and collection results
    // also have to see a product that is new to them, which none of its tags can tell.
    tags.push("products-index");
    if (payload.handle) {
      tags.push(tag("product", payload.handle), tag("recommendations", payload.handle));
    }
    if (id) {
      tags.push(`product-${id}`);
    }
  }

  if (topic.startsWith("collections/")) {
    // The listing shows titles and images, which an update changes
    tags.push("collections-index");
    if (payload.handle) {
      tags.push(tag("collection", payload.handle));
    }
    if (id) {
      tags.push(`collection-${id}`);
    }
  }

  return tags;
}
