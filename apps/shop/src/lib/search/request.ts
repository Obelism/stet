import { createPredictiveSearchServerHandlers, gql } from "@shopify/hydrogen";

const PRODUCT_FRAGMENT = gql(/* GraphQL */ `
  fragment PredictiveSearchProductFragment on Product {
    featuredImage {
      altText
      height
      url
      width
    }
    priceRange {
      minVariantPrice {
        amount
        currencyCode
      }
    }
  }
`);

export const predictiveSearchHandlers = createPredictiveSearchServerHandlers({
  fragments: {
    product: PRODUCT_FRAGMENT,
  },
  limit: 3,
  types: ["PRODUCT"],
});
