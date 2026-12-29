import { createCartServerHandlers } from "@shopify/hydrogen";

import { CART_FRAGMENT } from "@/lib/shopify/fragments/cart";

export const cartHandlers = createCartServerHandlers({ fragment: CART_FRAGMENT });
