// The social images of the docs pages, from the published `llms.txt`
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { FULL_NAME, ORIGIN } from '../src/site.ts'

const chrome = process.env.CHROME_PATH
if (!chrome) {
	throw new Error('Set CHROME_PATH to a Chrome or Chromium binary')
}

const app = fileURLToPath(new URL('..', import.meta.url))
const out = join(app, 'public/og')

const response = await fetch(`${ORIGIN}/llms.txt`)
if (!response.ok) {
	throw new Error(`llms.txt answered ${response.status}`)
}
const listed = /^- \[(.*)\]\([^)\s]*\/docs\/([\w-]+)(?:\.md)?\):(.*)$/gm
const pages = [...(await response.text()).matchAll(listed)].map(([, title, slug, description]) => ({
	slug: slug!,
	title: title!,
	description: description!.trim(),
}))
if (!pages.length) {
	throw new Error('llms.txt lists no docs')
}

const escape = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)

// Each file has its own characters, so each is a family
const faces = await Promise.all(
	['core', 'ext'].map(async (part) => {
		const font = await readFile(join(app, `public/fonts/Geist-${part}.woff2`), 'base64')
		return `@font-face { font-family: ${part}; font-weight: 100 900; src: url(data:font/woff2;base64,${font}); }`
	}),
)

const mark = `<svg width="51" height="51" viewBox="14.4 14.4 35.2 35.2" fill="#d4821e">
<path d="M28.48 14.4h7.04v35.2h-7.04zM14.4 28.48h35.2v7.04H14.4z"/>
<circle cx="21.44" cy="21.44" r="4.58"/><circle cx="42.56" cy="21.44" r="4.58"/>
<circle cx="21.44" cy="42.56" r="4.58"/><circle cx="42.56" cy="42.56" r="4.58"/></svg>`

const dots = Array.from({ length: 9 }, (_, i) => `<circle cx="${6 + i * 26}" cy="6" r="6"/>`)

const page = (title: string, description: string) => `<!doctype html>
<meta charset="utf-8">
<style>
${faces.join('\n')}
* { margin: 0; box-sizing: border-box; }
body { width: 1200px; height: 630px; overflow: hidden; position: relative; background: #fff; color: #171614; font-family: core, ext, sans-serif; font-weight: 500; }
header, main { position: absolute; left: 6px; width: 1188px; display: flex; border-radius: 14px; background: #f2f0ec; }
header { top: 6px; height: 120px; align-items: center; gap: 19px; padding-left: 64px; font-size: 40px; letter-spacing: -0.01em; }
main { top: 132px; height: 492px; flex-direction: column; justify-content: center; padding: 0 66px; }
h1, p { flex: none; display: -webkit-box; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }
h1 { -webkit-line-clamp: 2; font-size: 76px; font-weight: 500; line-height: 84px; letter-spacing: -0.02em; text-wrap: balance; }
p { -webkit-line-clamp: 3; margin-top: 16px; max-width: 980px; color: #625d57; font-size: 40px; line-height: 54px; letter-spacing: -0.01em; text-wrap: pretty; }
main svg { flex: none; margin-top: 36px; }
</style>
<header>${mark}${escape(FULL_NAME)}</header>
<main>
<h1>${escape(title)}</h1>
<p>${escape(description)}</p>
<svg width="220" height="12" fill="#171614">${dots.join('')}</svg>
</main>
`

const temporary = await mkdtemp(join(tmpdir(), 'og-'))
try {
	await rm(out, { recursive: true, force: true })
	await mkdir(out, { recursive: true })
	for (const { slug, title, description } of pages) {
		const html = join(temporary, `${slug}.html`)
		await writeFile(html, page(title, description))
		execFileSync(
			chrome,
			[
				'--headless',
				'--disable-gpu',
				'--hide-scrollbars',
				'--force-device-scale-factor=1',
				'--force-color-profile=srgb',
				'--window-size=1200,630',
				'--virtual-time-budget=2000',
				`--user-data-dir=${join(temporary, 'profile')}`,
				`--screenshot=${join(out, `${slug}.png`)}`,
				pathToFileURL(html).href,
			],
			{ stdio: 'ignore', timeout: 60_000 },
		)
		console.log(`public/og/${slug}.png`)
	}
} finally {
	await rm(temporary, { recursive: true, force: true })
}

const manifest = Object.fromEntries(pages.map(({ slug, title }) => [slug, title]))
await writeFile(join(app, 'src/og.gen.json'), `${JSON.stringify(manifest, null, '\t')}\n`)
