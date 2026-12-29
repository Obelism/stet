import { cn } from "cn";

import Image from "@/components/ui/image";
import { ImagePlaceholder } from "@/components/ui/image-placeholder";
import { Link } from "@/components/ui/link";
import type { CollectionWithThumbnail } from "@/lib/collections/types";

import styles from "./collection-card.module.css";

export interface CollectionCardProps {
  className?: string;
  collection: CollectionWithThumbnail;
  priority?: boolean;
  viewCollectionLabel: string;
}

// Two columns from 48rem. A cover crop of a wider image than the 4:3 box needs more than its width.
function cardSizes(aspectRatio: number) {
  const scale = Math.max(1, aspectRatio / (4 / 3));
  return `(min-width: 96rem) ${Math.ceil(712 * scale)}px, (min-width: 48rem) ${Math.ceil(47 * scale)}vw, ${Math.ceil(90 * scale)}vw`;
}

export function CollectionCard({
  className,
  collection,
  priority,
  viewCollectionLabel,
}: CollectionCardProps) {
  const { description, handle, thumbnail, title } = collection;

  return (
    <Link
      aria-label={`${viewCollectionLabel}: ${title}`}
      className={cn(styles.card, className)}
      href={`/collections/${handle}`}
    >
      <div className={styles.media}>
        {thumbnail ? (
          <Image
            alt={thumbnail.altText || title}
            className={styles.image}
            fill
            priority={priority}
            sizes={cardSizes(thumbnail.width / thumbnail.height || 1)}
            src={thumbnail.url}
          />
        ) : (
          <ImagePlaceholder className={styles.placeholder} />
        )}
      </div>
      <div className={styles.body}>
        <h2 className={styles.title}>{title}</h2>
        {description && <p className={styles.description}>{description}</p>}
      </div>
    </Link>
  );
}
