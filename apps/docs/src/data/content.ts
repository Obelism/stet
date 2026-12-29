// Content, cached. The webhook in `pages/_api/api/content/webhook.ts` refreshes by
// these tags: `content` is everything, for changes that can show anywhere.
import { defineData } from '@obelism/stet'
import { delivery } from '../cms/delivery.ts'
import { loadDoc, loadDocs, loadHome, loadSources } from '../cms/reader.ts'
import type { DocRow } from '../cms/views.ts'

// The webhook says when something changed, this only covers one that got lost
const MAX_AGE = 3600

// Data outlives a deploy. Bump when `cms/markdown.ts` or `cms/views.ts` gives
// another result for the same entry
const VERSION = 5

const changes = (rows: DocRow[]) => Object.fromEntries(rows.map((row) => [row.id, row.changedAt]))

export const getDocs = defineData({
	name: 'docs',
	version: VERSION,
	maxAge: MAX_AGE,
	tags: () => ['content', 'docs'],
	load: () => loadDocs(delivery()),
	// Stops an older answer of Content from replacing a newer one
	versions: changes,
})

/** For `llms-full.txt`, which wants the text and no HTML. */
export const getSources = defineData({
	name: 'sources',
	version: VERSION,
	maxAge: MAX_AGE,
	// The doc tags, so that unpublishing one purges its text
	tags: (rows) => ['content', 'docs', ...rows.map((row) => `doc:${row.slug}`)],
	load: () => loadSources(delivery()),
	versions: changes,
})

export const getDoc = defineData({
	name: 'doc',
	version: VERSION,
	maxAge: MAX_AGE,
	tags: (_, slug: string) => ['content', `doc:${slug}`],
	load: (slug: string) => loadDoc(delivery(), slug),
	versions: (doc) => (doc ? changes([doc]) : {}),
})

export const getHome = defineData({
	name: 'home',
	version: VERSION,
	maxAge: MAX_AGE,
	tags: () => ['content', 'home'],
	load: () => loadHome(delivery()),
	versions: (home) => (home ? { [home.id]: home.changedAt } : {}),
})

export const getRedirects = defineData({
	name: 'redirects',
	maxAge: MAX_AGE,
	tags: () => ['content', 'redirects'],
	load: () => delivery().redirects(),
})
