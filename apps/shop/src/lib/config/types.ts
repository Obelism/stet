import type { I18nConfig } from "@shopify/hydrogen";

export type CommerceLocale = Pick<I18nConfig, "country" | "language">;

export interface ShopConfig {
  localization: CommerceLocale & {
    locale: string;
  };
  pdp: {
    bundles: {
      isEnabled: boolean;
    };
    buyWithShop: {
      isEnabled: boolean;
    };
    complementaryProducts: {
      isEnabled: boolean;
    };
    quantityPicker: {
      isEnabled: boolean;
    };
    relatedProducts: {
      isEnabled: boolean;
    };
  };
  search: {
    isEnabled: boolean;
  };
  shopify: {
    webmcp: {
      isEnabled: boolean;
    };
  };
  site: {
    description: string;
    name: string;
    url: string;
    isIndexable: boolean;
  };
}
