// Stands in for Content without a token, so that a fresh clone runs. The real
// text lives in Content.
import type { Entry } from '@obelism/content'
import { GITHUB } from '../site.ts'
import type { Reader } from './reader.ts'

const entry = (path: string, fields: Record<string, unknown>): Entry => {
	const id = `entry_fixture_${path.replaceAll('/', '_')}`
	return {
		id,
		contentType: path === 'home' ? 'page' : 'docsPage',
		name: path,
		slug: path.split('/').at(-1)!,
		path,
		paths: { en: path },
		publishedAt: '2026-01-01T00:00:00.000Z',
		firstPublishedAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-01T00:00:00.000Z',
		fields,
	}
}

const NOTICE =
	'This is stand-in text: set `CONTENT_DELIVERY_TOKEN` in `apps/docs/.dev.vars` to see the real content.'

const SAMPLE = `export const getProduct = defineData({
	name: 'product',
	maxAge: 300,
	tags: (_, { handle }) => [\`product:\${handle}\`],
	load: async ({ handle }: { handle: string }) => {
		const url =
			\`https://api.example.com/products/\${encodeURIComponent(handle)}\`
		const response = await fetch(url)
		if (response.status === 404) {
			return null
		}
		if (!response.ok) {
			throw new Error(\`Source answered \${response.status}\`)
		}
		return response.json<{ title: string; price: number }>()
	},
})`

const home = entry('home', {
	title: 'Obelism Stet: fixture content',
	description: 'Stand-in content for local development.',
	layout: [
		{
			_uid: 'hero',
			_type: 'hero',
			heading: 'Waku on Cloudflare.',
			highlight: 'Fast pages, and data that survives a deploy.',
			text: 'Choose static, cached or dynamic per page, and keep your data cached when you ship a new version.',
			primaryLabel: 'Get started',
			primaryLink: { type: 'url', url: '/docs/getting-started' },
			secondaryLabel: 'View on GitHub',
			secondaryLink: { type: 'url', url: GITHUB },
			terminal: 'npm create @obelism/stet@latest my-app',
			caption: 'A new version renders its cached pages again, from the data, which stays.',
		},
		{
			_uid: 'statement',
			_type: 'statement',
			heading: 'A deploy clears',
			struck: 'cached pages.',
			rest: 'The data stands.',
			text: 'A new version renders its cached pages again, from the data, which stays.',
			note: 'Stet: a proofreader’s mark for “let it stand”.',
		},
		{
			_uid: 'kinds',
			_type: 'feature',
			anchor: 'kinds',
			figure: 'pages',
			heading: 'Three kinds of pages.',
			highlight: 'Pick one per page.',
			text: 'Static pages change only when you deploy. Cached pages are rendered on request and kept in Workers Cache. Dynamic pages render every time and stream.',
		},
		{
			_uid: 'data',
			_type: 'feature',
			anchor: 'data',
			figure: 'data',
			heading: 'Data that outlives a deploy.',
			highlight: 'And a source that fails.',
			text: 'Wrap a fetch in defineData. A new version renders its pages again from the cached result, and when the source fails the last good value is served.',
			samples: [
				{
					_uid: 'sample',
					_type: 'codeSample',
					filename: 'src/data/index.ts',
					language: 'ts',
					code: SAMPLE,
				},
			],
		},
		{
			_uid: 'tags',
			_type: 'feature',
			anchor: 'tags',
			figure: 'tags',
			heading: 'Fresh when something changes.',
			highlight: 'By tag.',
			text: 'A signed webhook, or revalidateTags in a server action, refreshes the data with those tags and purges the pages that used it.',
		},
		{
			_uid: 'images',
			_type: 'feature',
			anchor: 'images',
			figure: 'images',
			heading: 'Images from your own domain.',
			highlight: 'From sources you allow.',
			text: 'An Image component like the one in Next.js, without client JavaScript, resized by the source.',
		},
		{
			_uid: 'points',
			_type: 'points',
			anchor: 'good-to-know',
			heading: 'Good to know.',
			highlight: 'Before you choose it.',
			items: [
				{
					_uid: 'workers',
					_type: 'point',
					title: 'It needs Workers.',
					text: 'Cached data uses Workers Cache, a KV namespace and a Durable Object, declared in your Wrangler config.',
				},
				{
					_uid: 'waku',
					_type: 'point',
					title: 'Waku is pinned.',
					text: 'It works with Waku 1.0.0-rc.8. Some checks rely on Waku internals, so upgrade on purpose.',
				},
				{
					_uid: 'buffered',
					_type: 'point',
					title: 'Cached pages are buffered.',
					text: 'The whole page is rendered before the first byte, to know whether it may be cached.',
				},
			],
		},
		{
			_uid: 'closing',
			_type: 'closing',
			anchor: 'try',
			heading: 'Ready to try it?',
			label: 'Get started',
			link: { type: 'url', url: '/docs/getting-started' },
			secondaryLabel: 'View on GitHub',
			secondaryLink: { type: 'url', url: GITHUB },
		},
	],
})

const docs = [
	entry('docs/getting-started', {
		title: 'Getting started',
		description: 'A stand-in page.',
		order: 1,
		section: 'Start',
		body: `${NOTICE}\n\n## A heading\n\n\`\`\`ts title="src/pages/index.tsx"\nexport const answer = 42\n\`\`\`\n\nOn to [the next page](/docs/pages#tables).\n\n> [!NOTE]\n> A note, with \`code\` in it.\n\n> [!WARNING]\n> A warning.\n\n## A timeline\n\n\`\`\`timeline title="When the source stops answering"\n\`maxAge\` | You set it | Served without asking\n\`staleIfError\` | 7 days | The cache still has it\nKV copy | 30 days | The cache has nothing left\nAfter that, or without a copy, the call throws \`DataUnavailableError\`. Not to scale.\n\`\`\`\n`,
	}),
	entry('docs/pages', {
		title: 'Pages',
		seoTitle: 'Static, cached and dynamic pages',
		description: 'Another stand-in page.',
		order: 2,
		section: 'Build',
		body: '## Tables\n\n| A | B |\n| - | - |\n| 1 | 2 |\n',
	}),
]

export const fixtureReader: Reader = {
	docs: async () => docs,
	page: async (path) => [home, ...docs].find((each) => each.path === path) ?? null,
	redirects: async () => [],
}
