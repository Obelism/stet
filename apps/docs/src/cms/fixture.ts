// Stands in for Content without a token, so that a fresh clone runs. The real
// text lives in Content.
import type { Entry } from '@obelism/content'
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

const home = entry('home', {
	title: 'Obelism Stet: fixture content',
	description: 'Stand-in content for local development.',
	layout: [
		{
			_uid: 'hero',
			_type: 'hero',
			heading: 'Fixture content.',
			highlight: 'No Content token is set.',
			text: NOTICE.replaceAll('`', ''),
			primaryLabel: 'Get started',
			primaryLink: { type: 'url', url: '/docs/getting-started' },
			terminal: 'npm create @obelism/stet my-app',
			caption: 'A new version renders its cached pages again, from the data, which stays.',
		},
		{
			_uid: 'feature',
			_type: 'feature',
			anchor: 'data',
			heading: 'A feature.',
			text: 'With a code sample.',
			samples: [
				{
					_uid: 'sample',
					_type: 'codeSample',
					filename: 'src/data/index.ts',
					language: 'ts',
					code: 'export const answer = 42',
				},
			],
		},
		{
			_uid: 'points',
			_type: 'points',
			anchor: 'good-to-know',
			heading: 'Good to know.',
			items: [{ _uid: 'point', _type: 'point', title: 'A point.', text: 'About it.' }],
		},
		{ _uid: 'closing', _type: 'closing', anchor: 'try', heading: 'Ready to try it?' },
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
