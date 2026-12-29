import type { PagePolicy } from '../src/routes.ts'

/** What the Vite plugin would make, filled by each test. */
export const isStatic = false
export const files: string[] = []
export const declared: Record<string, PagePolicy> = {}
