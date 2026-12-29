import { Suspense } from "react";

import { ProductCard, ProductCardSkeleton } from "@/components/product-card/product-card";
import { JustifiedGrid, JustifiedGridItem } from "@/components/ui/justified-grid";
import { Link } from "@/components/ui/link";
import { getAspectRatio } from "@/lib/media";
import { getCatalogProducts } from "@/lib/product/server";

import styles from "./products-grid.module.css";

interface ProductsGridSkeletonProps {
  count: number;
  className?: string;
}

export function ProductsGridSkeleton({ count, className }: ProductsGridSkeletonProps) {
  return (
    <JustifiedGrid className={className}>
      {Array.from({ length: count }, (_, index) => (
        <JustifiedGridItem key={index} aspectRatio={index % 3 === 1 ? 3 / 4 : 3 / 2}>
          <ProductCardSkeleton
            imageClassName={index % 3 === 1 ? styles.portrait : styles.landscape}
          />
        </JustifiedGridItem>
      ))}
    </JustifiedGrid>
  );
}

interface ProductsGridProps {
  collectionUrl?: string;
  /** The first image is the LCP of the page. */
  priority?: boolean;
  limit: number;
  title?: string;
}

export function ProductsGrid({ collectionUrl, priority = false, limit, title }: ProductsGridProps) {
  return (
    <div className={styles.root}>
      {title && (
        <div className={styles.header}>
          <h2 className={styles.title}>{title}</h2>
          {collectionUrl && (
            <Link href={collectionUrl} className={styles.viewAll}>
              View All
            </Link>
          )}
        </div>
      )}
      <Suspense fallback={<ProductsGridSkeleton count={limit} />}>
        <ProductsGridContent priority={priority} limit={limit} outOfStockText="Out of Stock" />
      </Suspense>
    </div>
  );
}

async function ProductsGridContent({
  priority,
  limit,
  outOfStockText,
}: {
  priority: boolean;
  limit: number;
  outOfStockText: string;
}) {
  const products = await getCatalogProducts(limit);
  if (products.length === 0) return null;
  return (
    <JustifiedGrid>
      {products.map((product, index) => (
        <JustifiedGridItem key={product.id} aspectRatio={getAspectRatio(product.featuredImage)}>
          <ProductCard
            priority={priority && index === 0}
            product={product}
            outOfStockText={outOfStockText}
          />
        </JustifiedGridItem>
      ))}
    </JustifiedGrid>
  );
}
