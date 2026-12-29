import type { ShopConfig } from "./types";

export const shopConfig = {
  localization: {
    country: "US",
    language: "EN",
    locale: "en-US" as const,
  },
  pdp: {
    bundles: {
      isEnabled: false,
    },
    buyWithShop: {
      isEnabled: false,
    },
    complementaryProducts: {
      isEnabled: false,
    },
    quantityPicker: {
      isEnabled: false,
    },
    relatedProducts: {
      isEnabled: true,
    },
  },
  search: {
    isEnabled: true,
  },
  shopify: {
    webmcp: {
      isEnabled: false,
    },
  },
  site: {
    description:
      "Fine art prints from Photo Studio: mountains, forests, coasts and cities, printed on archival paper.",
    name: "Photo Studio",
    // Where this deployment is reached: the base of canonical and Open Graph URLs.
    url: "https://waku-photo-studio.obelism.studio",
    // Off, so this copy of the store is not indexed next to the real one.
    isIndexable: false,
  },
} satisfies ShopConfig;

export const isShopifyScriptsEnabled = shopConfig.shopify.webmcp.isEnabled;
