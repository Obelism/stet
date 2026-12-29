import { escapeHtml, SAFE_HREF } from '@obelism/content'
import { Marked, type Tokens } from 'marked'
import { createHighlighterCoreSync, type HighlighterCore } from 'shiki/core'
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript'
import json from 'shiki/langs/json.mjs'
import jsonc from 'shiki/langs/jsonc.mjs'
import sh from 'shiki/langs/shellscript.mjs'
import tsx from 'shiki/langs/tsx.mjs'
import ts from 'shiki/langs/typescript.mjs'
import dark from 'shiki/themes/github-dark-default.mjs'
import light from 'shiki/themes/github-light-default.mjs'
import { slugify, uniqueIds } from './slugify.ts'
import type { Heading } from './views.ts'

export const THEMES = { light: 'github-light-default', dark: 'github-dark-default' } as const

let shiki: HighlighterCore | undefined

const highlighter = () =>
	(shiki ??= createHighlighterCoreSync({
		themes: [light, dark],
		langs: [ts, tsx, json, jsonc, sh],
		engine: createJavaScriptRegexEngine(),
	}))

// Data is read again while a publish settles, mostly with code that did not
// change. Per isolate: a new one still compiles the grammars
const highlighted = new Map<string, string>()
const HIGHLIGHTS = 500

/** `info` is the fence line: a language and an optional `title="…"`. */
export function renderCode(code: string, info = '') {
	const key = `${info}\n${code}`
	const known = highlighted.get(key)
	if (known) {
		return known
	}
	const asked = info.split(' ')[0] || 'text'
	// An editor may name any language: without a grammar it is shown plain
	const lang = highlighter().getLoadedLanguages().includes(asked) ? asked : 'text'
	const title = /title="([^"]+)"/.exec(info)?.[1]
	const html = highlighter().codeToHtml(code.trimEnd(), {
		lang,
		themes: THEMES,
		defaultColor: false,
	})
	const label = escapeHtml(title ?? (asked === 'sh' ? 'Terminal' : asked))
	const figure = `<figure class="code"><figcaption><span title="${label}"><bdi>${label}</bdi></span><button type="button" data-copy data-numbers-id="copy_code" aria-label="Copy ${label}">Copy</button></figcaption>${html}</figure>`
	if (highlighted.size >= HIGHLIGHTS) {
		highlighted.clear()
	}
	highlighted.set(key, figure)
	return figure
}

/** Markdown from an editor: raw HTML is shown as text, and unsafe links are not links. */
export function renderMarkdown(body: string) {
	const headings: Heading[] = []
	const unique = uniqueIds()
	const marked = new Marked({
		renderer: {
			html: ({ text }: Tokens.HTML | Tokens.Tag) => escapeHtml(text),
			link({ href, tokens }: Tokens.Link) {
				return SAFE_HREF.test(href) ? false : this.parser.parseInline(tokens)
			},
			image: ({ href, text }: Tokens.Image) => (SAFE_HREF.test(href) ? false : escapeHtml(text)),
			code: ({ text, lang }: Tokens.Code) => renderCode(text, lang),
			heading({ tokens, depth }: Tokens.Heading) {
				const inner = this.parser.parseInline(tokens)
				const text = inner.replace(/<[^>]+>/g, '')
				const id = unique(slugify(text))
				if (depth < 4 && text.trim()) {
					headings.push({ id, text, depth })
				}
				// A link can not hold another
				const linked = inner.includes('<a ') ? inner : `<a href="#${id}">${inner}</a>`
				return `<h${depth} id="${id}">${linked}</h${depth}>\n`
			},
		},
	})
	// Wide tables scroll on their own, by keyboard too
	const html = marked
		.parse(body, { async: false })
		.replaceAll('<table>', '<div class="table" tabindex="0"><table>')
		.replaceAll('</table>', '</table></div>')
	return { html, headings }
}
