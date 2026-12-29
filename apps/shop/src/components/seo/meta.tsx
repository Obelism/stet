import { shopConfig } from "@/lib/config";

interface MetaProps {
  description?: string;
  image?: string;
  noIndex?: boolean;
  title?: string;
  url?: string;
}

/** The metadata of a page. React moves it into the head. */
export function Meta({ description, image = "/og-default.png", noIndex, title, url }: MetaProps) {
  const { name, url: siteUrl } = shopConfig.site;
  const absolute = (path: string) => new URL(path, siteUrl).href;
  const fullTitle = title ? `${title} | ${name}` : name;
  return (
    <>
      <title>{fullTitle}</title>
      <meta name="description" content={description ?? shopConfig.site.description} />
      <meta name="generator" content={name} />
      {noIndex ? <meta name="robots" content="noindex, nofollow" /> : null}
      {url ? <link rel="canonical" href={absolute(url)} /> : null}
      <meta property="og:title" content={title ?? name} />
      <meta property="og:description" content={description ?? shopConfig.site.description} />
      <meta property="og:site_name" content={name} />
      <meta property="og:image" content={absolute(image)} />
      {url ? <meta property="og:url" content={absolute(url)} /> : null}
      <meta name="twitter:card" content="summary_large_image" />
    </>
  );
}
