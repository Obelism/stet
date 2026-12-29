import type { ReactNode } from "react";

import styles from "./cms-entry.module.css";

interface CmsEntryProps<TEntry> {
  children: (entry: TEntry) => ReactNode;
  published: TEntry | null;
}

export function CmsEntry<TEntry>({ children, published }: CmsEntryProps<TEntry>) {
  return (
    <div className={styles.entry}>
      {published ? <div className={styles.published}>{children(published)}</div> : null}
    </div>
  );
}
