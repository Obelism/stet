import { imageUrl } from "@obelism/content";
import type { ImageOptions, ImageSource } from "@obelism/stet/worker";
import { env } from "cloudflare:workers";

/** Shopify's CDN resizes, and picks AVIF or WebP by `Accept`. */
const shopify: ImageSource = {
  host: "cdn.shopify.com",
  // This store's files only: the CDN host serves every store's
  pathPrefix: "/s/files/1/0985/3285/1785/",
  versionParam: "v",
  publicUrl: true,
  load({ url, width, quality, format }) {
    // Cloudflare shares a subrequest between formats of one URL, whatever their `Accept`
    url.searchParams.set("accept", format);
    url.searchParams.set("width", String(width));
    if (quality) {
      url.searchParams.set("quality", String(quality));
    }
    return url.href;
  },
};

/** Content resizes and re-encodes its own assets. */
const content: ImageSource = {
  host: "content.obelism.studio",
  // Asset ids have no space in their path, so this can't be narrowed to ours
  pathPrefix: "/assets/",
  publicUrl: true,
  load({ url, width, quality = 75, format }) {
    const resized = new URL(imageUrl(url.href, { format: "auto", q: quality, w: width }));
    // To keep formats apart on the way, as for Shopify
    resized.searchParams.set("accept", format);
    return resized.href;
  },
};

export const images: ImageOptions = {
  // Only what is not cached counts, per client and per Cloudflare location
  async limit(request) {
    const key = request.headers.get("CF-Connecting-IP") ?? "unknown";
    return (await env.IMAGE_LIMIT.limit({ key })).success;
  },
  sources: [shopify, content],
};
