"use client";

import { linkHref } from "@obelism/content";
import { RichText, type RichTextMarkProps } from "@obelism/content-react";
import { cn } from "cn";

import { CollectionCard } from "@/components/collections/collection-card";
import { Price } from "@/components/product/price";
import Image from "@/components/ui/image";
import { Link } from "@/components/ui/link";
import type {
  FeaturedPrint,
  FeaturedSeries,
  Image as ImageBlock,
  Intro,
  Quote,
  Text,
} from "@/content/content-types";
import { HOME_PATH, leadImage, resolveBlocks } from "@/lib/cms";
import type { CmsBodyBlock, CmsBodyEntry } from "@/lib/cms/types";
import type { CollectionWithThumbnail } from "@/lib/collections/types";
import type { ProductCard } from "@/lib/product/types";

import styles from "./cms-body-client.module.css";

interface CmsBodyClientProps {
  className?: string;
  collections: CollectionWithThumbnail[];
  entry: CmsBodyEntry;
  introHeading: "h1" | "h2";
  priorityImage?: boolean;
  products: ProductCard[];
}

export function CmsBodyClient({
  className,
  collections,
  entry,
  introHeading,
  priorityImage,
  products,
}: CmsBodyClientProps) {
  const blocks = resolveBlocks(entry.fields.body);
  const priorityBlock = priorityImage ? leadImage(blocks) : undefined;
  return (
    <div className={cn(styles.body, className)}>
      {blocks.map((block) => (
        <CmsBlock
          key={block._uid}
          block={block}
          collections={collections}
          introHeading={introHeading}
          priority={block === priorityBlock}
          products={products}
        />
      ))}
    </div>
  );
}

interface CmsBlockProps {
  block: CmsBodyBlock;
  collections: CollectionWithThumbnail[];
  introHeading: "h1" | "h2";
  priority: boolean;
  products: ProductCard[];
}

function CmsBlock({ block, collections, introHeading, priority, products }: CmsBlockProps) {
  switch (block._type) {
    case "intro":
      return <IntroBlock block={block} heading={introHeading} />;
    case "text":
      return <TextBlock block={block} />;
    case "image":
      return <ImageBlockView block={block} priority={priority} />;
    case "quote":
      return <QuoteBlock block={block} />;
    case "featuredSeries":
      return <FeaturedSeriesBlock block={block} collections={collections} />;
    case "featuredPrint":
      return <FeaturedPrintBlock block={block} products={products} />;
    default:
      return null;
  }
}

// Content stores what editors type, so only site paths, anchors and web, mail or phone links render.
const SAFE_HREF = /^(\/(?!\/)|#|https?:|mailto:|tel:)/i;

function safeHref(value: string | null | undefined) {
  return value && SAFE_HREF.test(value) ? value : null;
}

function href(link: Parameters<typeof linkHref>[0]) {
  return safeHref(linkHref(link, { url: (path) => (path === HOME_PATH ? "/" : `/${path}`) }));
}

function LinkMark({ children, mark }: RichTextMarkProps) {
  const target = safeHref(typeof mark.attrs?.href === "string" ? mark.attrs.href : null);
  if (!target) return <>{children}</>;
  return (
    <Link href={target} className={styles.linkMark}>
      {children}
    </Link>
  );
}

const RICH_TEXT_MARKS = { link: LinkMark };

interface ProseProps {
  document: Text["text"];
}

function Prose({ document }: ProseProps) {
  return (
    <div className={styles.prose}>
      <RichText document={document} marks={RICH_TEXT_MARKS} />
    </div>
  );
}

interface IntroBlockProps {
  block: Intro;
  heading: "h1" | "h2";
}

function IntroBlock({ block, heading: Heading }: IntroBlockProps) {
  return (
    <section className={styles.intro}>
      {block.heading ? <Heading className={styles.introHeading}>{block.heading}</Heading> : null}
      <div className={styles.introText}>
        <Prose document={block.text} />
      </div>
      {resolveBlocks(block.links).length > 0 ? (
        <nav aria-label={block.heading ?? "Links"} className={styles.introLinks}>
          {resolveBlocks(block.links).map((item) => {
            const target = href(item.link);
            return target ? (
              <Link key={item._uid} className={styles.introLink} href={target}>
                {item.label}
              </Link>
            ) : null;
          })}
        </nav>
      ) : null}
    </section>
  );
}

interface TextBlockProps {
  block: Text;
}

function TextBlock({ block }: TextBlockProps) {
  return (
    <section className={styles.text}>
      {block.heading ? <h2 className={styles.heading}>{block.heading}</h2> : null}
      <Prose document={block.text} />
    </section>
  );
}

const IMAGE_WIDTHS = { full: null, narrow: styles.narrow, wide: styles.wide } as const;

// The widths above, inside `Container`
const IMAGE_SIZES = {
  full: "(min-width: 96rem) 91rem, calc(100vw - 2.5rem)",
  narrow: "(min-width: 38.5rem) 36rem, calc(100vw - 2.5rem)",
  wide: "(min-width: 58.5rem) 56rem, calc(100vw - 2.5rem)",
} as const;

interface ImageBlockViewProps {
  block: ImageBlock;
  priority: boolean;
}

function ImageBlockView({ block, priority }: ImageBlockViewProps) {
  const { image } = block;
  if (!image?.width || !image.height) return null;
  const alt = typeof image.alt === "string" ? image.alt : (Object.values(image.alt ?? {})[0] ?? "");
  return (
    <figure className={cn(styles.image, IMAGE_WIDTHS[block.width ?? "wide"])}>
      <Image
        alt={alt}
        className={styles.media}
        height={image.height}
        priority={priority}
        sizes={IMAGE_SIZES[block.width ?? "wide"]}
        src={image.url}
        width={image.width}
      />
      {block.caption ? <figcaption className={styles.caption}>{block.caption}</figcaption> : null}
    </figure>
  );
}

interface QuoteBlockProps {
  block: Quote;
}

function QuoteBlock({ block }: QuoteBlockProps) {
  return (
    <figure className={styles.quote}>
      <blockquote className={styles.quoteText}>{block.quote}</blockquote>
      {block.attribution ? (
        <figcaption className={styles.attribution}>{block.attribution}</figcaption>
      ) : null}
    </figure>
  );
}

interface FeaturedSeriesBlockProps {
  block: FeaturedSeries;
  collections: CollectionWithThumbnail[];
}

function FeaturedSeriesBlock({ block, collections }: FeaturedSeriesBlockProps) {
  const picked = (block.collections ?? []).flatMap(
    (item) => collections.find(({ id }) => id === item.id) ?? [],
  );
  if (picked.length === 0) return null;
  return (
    <section className={styles.featuredSeries}>
      {block.heading ? <h2 className={styles.heading}>{block.heading}</h2> : null}
      <div className={styles.seriesGrid}>
        {picked.map((collection) => (
          <CollectionCard
            key={collection.handle}
            collection={collection}
            viewCollectionLabel="View this series"
          />
        ))}
      </div>
    </section>
  );
}

interface FeaturedPrintBlockProps {
  block: FeaturedPrint;
  products: ProductCard[];
}

function FeaturedPrintBlock({ block, products }: FeaturedPrintBlockProps) {
  const product = products.find(({ id }) => id === block.product?.id);
  if (!product) return null;
  const image = product.featuredImage;
  return (
    <section className={styles.featuredPrint}>
      {image ? (
        <Image
          alt={image.altText || product.title}
          className={styles.media}
          height={image.height}
          sizes="(min-width: 48rem) 50vw, calc(100vw - 2.5rem)"
          src={image.url}
          width={image.width}
        />
      ) : null}
      <div className={styles.printDetails}>
        <h2 className={styles.printTitle}>{product.title}</h2>
        {block.text ? <p className={styles.printText}>{block.text}</p> : null}
        <p className={styles.printPrice}>
          From
          <Price
            amount={product.price.amount}
            currencyCode={product.price.currencyCode}
            className={styles.price}
          />
        </p>
        <Link className={styles.printLink} href={`/products/${product.handle}`}>
          View the print
        </Link>
      </div>
    </section>
  );
}
