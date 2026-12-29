import { createShopifyRequestContext } from "@shopify/hydrogen";
import { getRequest } from "waku/router/server";

import { cartHandlers } from "@/lib/cart/request";
import type { Cart } from "@/lib/cart/types";
import { shopConfig } from "@/lib/config";
import { createRequestStorefrontClient } from "@/lib/shopify/storefront/server";

// Carts are per visitor, so they are only read here: in server actions, never in a render.
export async function getCart(): Promise<Cart | undefined> {
  const cookie = getRequest().headers.get("cookie");
  const { country, language } = shopConfig.localization;
  // An empty request ID suppresses Hydrogen's synchronous UUID fallback.
  const requestContext = createShopifyRequestContext({
    i18n: { country, language },
    request: { headers: new Headers({ "x-request-id": "" }) },
  });
  const { data } = await cartHandlers.get({
    // Hydrogen only takes the cart ID from the cookie
    request: new Request("https://shop.internal/api/cart", { headers: cookie ? { cookie } : {} }),
    storefrontClient: createRequestStorefrontClient(requestContext),
  });
  return data.cart ?? undefined;
}
