import { createSourceFetch } from "@obelism/stet";
import {
  type AnyStorefrontQueryString,
  type GqlRestParam,
  type StorefrontClient,
  createShopifyRequestContext,
  createStorefrontClient,
} from "@shopify/hydrogen";

import { shopConfig } from "@/lib/config";
import type { CommerceLocale } from "@/lib/config/types";
import { env } from "@/lib/env";
import type { ResultOf, StorefrontResponse } from "@/lib/shopify/types";
import { countCall } from "@/lib/stats";

const REQUEST_TIMEOUT_MS = 10_000;

// The Storefront API sends no rate limit headers, only a query complexity score.
const sourceFetch = createSourceFetch({
  name: "shopify",
  fetch: (input, init) => {
    countCall(`shopify:${operationName(init?.body)}`);
    return fetch(input, init);
  },
  readBudget: () => null,
});

function operationName(body: RequestInit["body"]): string {
  if (typeof body !== "string") return "anonymous";
  try {
    const { query } = JSON.parse(body) as { query?: string };
    return query?.match(/\b(?:query|mutation)\s+(\w+)/)?.[1] ?? "anonymous";
  } catch {
    return "anonymous";
  }
}

// Hydrogen lacks operation URL annotations, so custom fetch adds them.
const customFetchApi: typeof fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const operation = operationName(init?.body);
  const annotated = `${url}${url.includes("?") ? "&" : "?"}operation=${operation}`;
  const headers = new Headers(init?.headers);
  headers.set("Accept-Encoding", "gzip, br");

  return sourceFetch(annotated, { ...init, headers });
};

// Hydrogen overrides locale variables from client config, requiring a client per locale pair.
export function createRequestStorefrontClient(
  requestContext: ReturnType<typeof createShopifyRequestContext>,
): StorefrontClient {
  return createStorefrontClient({
    config: {
      defaultTimeoutInMs: REQUEST_TIMEOUT_MS,
      fetch: customFetchApi,
      publicStorefrontToken: env.NEXT_PUBLIC_SHOPIFY_STOREFRONT_ACCESS_TOKEN,
      storeDomain: env.NEXT_PUBLIC_SHOPIFY_STORE_DOMAIN,
    },
    requestContext,
    type: "public",
  });
}

function getClient(
  country: CommerceLocale["country"],
  language: CommerceLocale["language"],
): StorefrontClient {
  return createRequestStorefrontClient(
    createShopifyRequestContext({
      i18n: { country, language },
      // An empty request ID suppresses Hydrogen's synchronous UUID fallback.
      request: new Request(`https://${env.NEXT_PUBLIC_SHOPIFY_STORE_DOMAIN}`, {
        headers: { "x-request-id": "" },
      }),
    }),
  );
}

export const storefront = {
  async request<Doc extends AnyStorefrontQueryString>(
    doc: Doc,
    ...[options]: GqlRestParam<Doc, { locale?: CommerceLocale }>
  ): Promise<StorefrontResponse<ResultOf<Doc>>> {
    const locale = options?.locale ?? shopConfig.localization;
    const client = getClient(locale.country, locale.language);
    const { data, errors } = await client.graphql(doc, {
      signal: options?.signal,
      variables: options?.variables,
    } as never);
    return { data: data as ResultOf<Doc> | null, errors };
  },
};
