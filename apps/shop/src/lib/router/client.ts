"use client";

import { useRouter as useWakuRouter } from "waku";

interface NavigateOptions {
  scroll?: boolean;
}

export function useRouter() {
  const router = useWakuRouter();
  return {
    push: (href: string, options?: NavigateOptions) => void router.push(href as "/", options),
    replace: (href: string, options?: NavigateOptions) => void router.replace(href as "/", options),
  };
}

export function useSearchParams() {
  return new URLSearchParams(useWakuRouter().query);
}
