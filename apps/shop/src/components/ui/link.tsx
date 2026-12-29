"use client";

import type { ComponentProps } from "react";
import { Link as WakuLink } from "waku";

interface LinkProps extends Omit<ComponentProps<"a">, "href"> {
  href: string;
  /** Fetches the page when the pointer enters. */
  prefetch?: boolean;
  scroll?: boolean;
}

export function Link({ children, href, prefetch = true, scroll, ...props }: LinkProps) {
  if (!href.startsWith("/") || href.startsWith("//")) {
    return (
      <a href={href} {...props}>
        {children}
      </a>
    );
  }
  return (
    <WakuLink
      {...props}
      to={href as "/"}
      scroll={scroll}
      unstable_prefetchOnEnter={prefetch ? {} : undefined}
    >
      {children}
    </WakuLink>
  );
}
