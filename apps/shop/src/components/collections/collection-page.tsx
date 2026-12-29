import { type ReactNode, Suspense } from "react";

import { BrowseResultsFallback } from "@/components/collections/browse";
import { CollectionBrowseFrame } from "@/components/collections/collection-browse-provider";
import { BreadcrumbSchema } from "@/components/schema/breadcrumb-schema";
import { CollectionSchema } from "@/components/schema/collection-schema";
import { Container } from "@/components/ui/container";
import { Link } from "@/components/ui/link";
import { Page } from "@/components/ui/page";
import { Sections } from "@/components/ui/sections";
import type { Collection } from "@/lib/collections/types";

import styles from "./collection-page.module.css";

interface CollectionLayoutProps {
  children: ReactNode;
  collection: Collection;
  handle: string;
}

// Filtered and sorted views share this layout, so the header stays mounted between them.
export function CollectionLayout({ children, collection, handle }: CollectionLayoutProps) {
  return (
    <>
      <Page className={styles.page}>
        <Container>
          <Sections>
            <CollectionHeader collection={collection} handle={handle} homeLabel="Home" />
            <CollectionBrowseFrame handle={handle} path={`/collections/${handle}`}>
              {children}
            </CollectionBrowseFrame>
          </Sections>
        </Container>
      </Page>
    </>
  );
}

interface CollectionBrowseBoundaryProps {
  children: ReactNode;
}

export function CollectionBrowseBoundary({ children }: CollectionBrowseBoundaryProps) {
  return <Suspense fallback={<BrowseResultsFallback />}>{children}</Suspense>;
}

function CollectionHeader({
  collection,
  handle,
  homeLabel,
}: {
  collection: Collection;
  handle: string;
  homeLabel: string;
}) {
  const { title, description, updatedAt } = collection;

  const breadcrumbItems = [
    { name: homeLabel, path: "/" },
    { name: title, path: `/collections/${handle}` },
  ];

  return (
    <>
      <BreadcrumbSchema items={breadcrumbItems} />
      <CollectionSchema collection={{ handle, title, description, updatedAt }} />
      <div className={styles.header}>
        <p className={styles.eyebrow}>Series</p>
        <h1 className={styles.title}>
          <Link href={`/collections/${handle}`}>{title}</Link>
        </h1>
        {description && <p className={styles.description}>{description}</p>}
      </div>
    </>
  );
}
