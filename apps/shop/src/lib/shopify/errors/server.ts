import type { GraphQLFormattedError } from "@shopify/hydrogen";

import type { StorefrontResponse } from "@/lib/shopify/types";

// Shopify reports throttling and internal failures as GraphQL errors on HTTP 200 responses. A load
// has to fail on them, or a partial result would be cached.
export function assertStorefrontOk<T>(
  response: StorefrontResponse<T>,
  operation: string,
): asserts response is { data: T; errors?: GraphQLFormattedError[] } {
  if (response.errors?.length) {
    throw new Error(`Shopify ${operation} failed: ${response.errors[0].message}`, {
      cause: { errors: response.errors, operation },
    });
  }
  if (!response.data) {
    throw new Error(`Shopify ${operation}: no data returned`);
  }
}

export async function withFallback<T>(promise: Promise<T>, fallback: T): Promise<T> {
  try {
    return await promise;
  } catch {
    return fallback;
  }
}
