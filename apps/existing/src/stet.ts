import { defineStet } from '@obelism/stet'

// The public paths of the catch-all page. Any other path renders live
const cached = ['/', '/about', '/contact', '/token', '/stamp', '/members', '/offers']

export default defineStet({
	pages: {
		'/[...slugs]': {
			maxAge: 300,
			swr: 600,
			searchParams: ['sort'],
			match: (path) => cached.includes(path),
		},
		'/shelf/[item]': { maxAge: 300, swr: 600 },
	},
	bypass: { cookies: ['session', 'draft'], accept: ['text/markdown'] },
})
