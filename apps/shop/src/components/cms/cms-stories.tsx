import { leadImage, resolveBlocks } from "@/lib/cms";
import { getPrintPage, getSeriesPage } from "@/lib/cms/server";

import { CmsBody } from "./cms-body";
import { CmsEntry } from "./cms-entry";

export async function SeriesStory({ collectionId }: { collectionId: string }) {
  const published = await getSeriesPage(collectionId);
  return (
    <CmsEntry published={published}>{(entry) => <CmsBody entry={entry} priorityImage />}</CmsEntry>
  );
}

/** Whether the story starts with the image that is the LCP of its page. */
export async function seriesStoryHasLeadImage(collectionId: string) {
  const published = await getSeriesPage(collectionId);
  return !!published && leadImage(resolveBlocks(published.fields.body)) !== undefined;
}

export async function PrintStory({ productId }: { productId: string }) {
  const published = await getPrintPage(productId);
  return <CmsEntry published={published}>{(entry) => <CmsBody entry={entry} />}</CmsEntry>;
}
