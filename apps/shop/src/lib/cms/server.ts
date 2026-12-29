import { ContentClient } from "@obelism/content";
import { createSourceFetch, defineData } from "@obelism/stet";

import type { Page, PrintPage, SeriesPage } from "@/content/content-types";
import { CONTENT_MAX_AGE } from "@/lib/cache";
import { env } from "@/lib/env";
import { countCall } from "@/lib/stats";

import { deliveryOnly } from "./delivery-fetch";
import { parseContentEnvironment } from "./index";
import type { CmsQuery } from "./types";

const sourceFetch = createSourceFetch({
  name: "content",
  fetch: async (input, init) => {
    countCall("content");
    const response = await fetch(input, init);
    if (!response.ok) countCall("failed:content");
    return response;
  },
  readBudget: () => null,
});

const delivery = () =>
  new ContentClient({
    environment: parseContentEnvironment(env.CONTENT_ENVIRONMENT),
    fetch: deliveryOnly((input, init) =>
      sourceFetch(input instanceof Request ? input.url : String(input), init),
    ),
    space: env.CONTENT_SPACE_ID,
    token: env.CONTENT_DELIVERY_TOKEN,
  });

export const pageQuery =
  (path: string): CmsQuery<Page> =>
  (client) =>
    client.getPage<Page>(path, { depth: 2 });

export const seriesPageQuery =
  (collectionId: string): CmsQuery<SeriesPage> =>
  (client) =>
    client.getFirstEntry<SeriesPage>({
      contentType: "seriesPage",
      depth: 2,
      fields: { collection: collectionId },
    });

export const printPageQuery =
  (productId: string): CmsQuery<PrintPage> =>
  (client) =>
    client.getFirstEntry<PrintPage>({
      contentType: "printPage",
      depth: 2,
      fields: { product: productId },
    });

export const getCmsPage = defineData({
  name: "cms-page",
  maxAge: CONTENT_MAX_AGE,
  tags: () => ["cms"],
  load: (path: string) => pageQuery(path)(delivery()),
});

export const getSeriesPage = defineData({
  name: "cms-series-page",
  maxAge: CONTENT_MAX_AGE,
  tags: () => ["cms"],
  load: (collectionId: string) => seriesPageQuery(collectionId)(delivery()),
});

export const getPrintPage = defineData({
  name: "cms-print-page",
  maxAge: CONTENT_MAX_AGE,
  tags: () => ["cms"],
  load: (productId: string) => printPageQuery(productId)(delivery()),
});
