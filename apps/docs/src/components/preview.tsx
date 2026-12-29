'use client'

// Only a preview refers to this file, so visitors never load it
import type { Entry } from '@obelism/content'
import { ContentBridge, useLiveEntry } from '@obelism/content-react'
import { codeKey, toHome, type Highlight } from '../cms/views.ts'
import { Landing } from './landing.tsx'

/** Selects in the canvas, and reloads the frame after a save. */
export const Bridge = () => <ContentBridge />

const escape = (text: string) => text.replace(/[&<>"]/g, (char) => `&#${char.charCodeAt(0)};`)

/** The landing page as it is typed. Code that changed is plain until saved. */
export function LiveLanding({ entry, code }: { entry: Entry; code: Record<string, string> }) {
	const highlight: Highlight = (source, info) =>
		code[codeKey(source, info)] ??
		`<figure class="code"><pre class="shiki"><code>${escape(source)}</code></pre></figure>`
	return <Landing home={toHome(useLiveEntry(entry), highlight)} editing />
}
