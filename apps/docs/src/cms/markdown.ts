import { escapeHtml, SAFE_HREF } from '@obelism/content'
import { Marked, type RendererObject, type Tokens } from 'marked'
import { createHighlighterCoreSync, type HighlighterCore } from 'shiki/core'
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript'
import json from 'shiki/langs/json.mjs'
import jsonc from 'shiki/langs/jsonc.mjs'
import sh from 'shiki/langs/shellscript.mjs'
import tsx from 'shiki/langs/tsx.mjs'
import ts from 'shiki/langs/typescript.mjs'
import { slugify, uniqueIds } from './slugify.ts'
import type { Heading } from './views.ts'

const colored = (foreground: string, ...scope: string[]) => ({ scope, settings: { foreground } })

/** Code is dark in both colour schemes, so there is one theme. */
export const THEME = {
	name: 'obelism',
	type: 'dark' as const,
	colors: { 'editor.background': '#1f1d1b', 'editor.foreground': '#f2f0ec' },
	tokenColors: [
		colored('#8b857e', 'comment', 'punctuation.definition.comment'),
		colored('#9cc3f5', 'string', 'string punctuation.definition', 'support.type.property-name'),
		colored(
			'#f2a15b',
			'keyword',
			'storage',
			'constant.numeric',
			'constant.language',
			'entity.name.command',
		),
		// A command's arguments and builtins are no strings or keywords
		colored(
			'#f2f0ec',
			'keyword.operator',
			'storage.type.function.arrow',
			'string.unquoted.argument.shell',
			'support.function.builtin.shell',
		),
		colored('#f2a15b', 'keyword.operator.new', 'keyword.operator.expression'),
	],
}

let shiki: HighlighterCore | undefined

const highlighter = () =>
	(shiki ??= createHighlighterCoreSync({
		themes: [THEME],
		langs: [ts, tsx, json, jsonc, sh],
		engine: createJavaScriptRegexEngine(),
	}))

// Data is read again while a publish settles, mostly with code that did not
// change. Per isolate: a new one still compiles the grammars
const highlighted = new Map<string, string>()
const HIGHLIGHTS = 500

const titleOf = (info: string) => /title="([^"]+)"/.exec(info)?.[1]

/** The parts of a line between its pipes, except those inside code. */
const split = (line: string) =>
	line
		.split(/(`[^`]*`)/)
		.reduce<string[]>(
			(parts, piece, index) => {
				const [first, ...rest] = index % 2 ? [piece] : piece.split('|')
				parts[parts.length - 1] += first
				parts.push(...rest)
				return parts
			},
			[''],
		)
		.map((part) => part.trim())

/** A `timeline` block: lines of three parts are steps, the rest is the caption. */
function renderTimeline(code: string, info: string, inline: (text: string) => string) {
	const steps: string[][] = []
	const caption: string[] = []
	for (const line of code.split('\n').map((each) => each.trim())) {
		const parts = split(line)
		if (parts.length === 3 && !parts.includes('')) {
			steps.push(parts)
		} else if (parts.length > 1) {
			return
		} else if (line) {
			caption.push(line)
		}
	}
	if (!steps.length) {
		return
	}
	const title = escapeHtml(titleOf(info) ?? '')
	const items = steps.map(([name, detail, text], index) => {
		const parts = [name!, detail!, text!].map(inline)
		// Later steps are drawn longer
		return `<li style="--weight: ${index + 2}"><span class="timeline-name">${parts[0]}</span><span class="timeline-detail">${parts[1]}</span><span class="timeline-text">${parts[2]}</span></li>`
	})
	const heading = title && `<p class="timeline-title">${title}</p>`
	const label = title && ` aria-label="${title}"`
	const end = caption.length ? `<p class="timeline-end">${inline(caption.join(' '))}</p>` : ''
	return `<figure class="timeline"${label}>${heading}<ol role="list">${items.join('')}</ol>${end}</figure>\n`
}

// Obelism's own margin marks: the four dots of a note, the dotted obelus of a warning
const dot = (x: number, y: number) => `<circle cx="${x}" cy="${y}" r="1.6"/>`
const NOTES = {
	note: { label: 'Note', mark: dot(12, 7) + dot(12, 17) + dot(7, 12) + dot(17, 12) },
	warning: {
		label: 'Watch out',
		mark: dot(12, 8) + dot(12, 16) + '<path d="M6 11.25H18V12.75H6Z"/>',
	},
}
const ALERT = /^\[!(NOTE|WARNING)\][ \t]*(?:\n|$)/i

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
	const title = titleOf(info)
	const html = highlighter().codeToHtml(code.trimEnd(), {
		lang,
		theme: THEME.name,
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
	const safe: RendererObject = {
		html: ({ text }: Tokens.HTML | Tokens.Tag) => escapeHtml(text),
		link({ href, tokens }: Tokens.Link) {
			return SAFE_HREF.test(href) ? false : this.parser.parseInline(tokens)
		},
		image: ({ href, text }: Tokens.Image) => (SAFE_HREF.test(href) ? false : escapeHtml(text)),
	}
	// Inside a timeline: the same rules, none of the page's blocks
	const plain = new Marked({ renderer: safe })
	const inline = (part: string) => plain.parseInline(part, { async: false })
	const marked = new Marked(
		{ renderer: safe },
		{
			renderer: {
				code({ text, lang = '' }: Tokens.Code) {
					const timeline = lang.split(' ')[0] === 'timeline' && renderTimeline(text, lang, inline)
					return timeline || renderCode(text, lang)
				},
				blockquote({ tokens }: Tokens.Blockquote) {
					const [first, ...rest] = tokens
					const alert = first?.type === 'paragraph' && ALERT.exec(first.raw)
					if (!alert) {
						return false
					}
					const kind = alert[1]!.toLowerCase() as keyof typeof NOTES
					const { label, mark } = NOTES[kind]
					const text = this.parser
						.parseInline((first as Tokens.Paragraph).tokens)
						.replace(/^\[!\w+\]\s*(<br>)?\s*/, '')
					const body = `${text && `<p>${text}</p>\n`}${this.parser.parse(rest)}`
					return `<div class="note" data-kind="${kind}" role="note"><p class="note-label"><svg viewBox="0 0 24 24" aria-hidden="true">${mark}</svg>${label}</p>${body}</div>\n`
				},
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
		},
	)
	// Wide tables scroll on their own, by keyboard too
	const html = marked
		.parse(body, { async: false })
		.replaceAll('<table>', '<div class="table" tabindex="0"><table>')
		.replaceAll('</table>', '</table></div>')
	return { html, headings }
}
