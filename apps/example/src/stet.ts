import { defineStet } from '@obelism/stet'
import { isDraft } from './draft.ts'
import { visitorGateway } from './visitor.ts'

export default defineStet({
	// The other cached pages export a `pageCache`. This one needs code
	pages: {
		'/collections/[id]': {
			maxAge: 300,
			swr: 600,
			searchParams: ['sort'],
			// Filters have unbounded values
			uncachedParams: (name) => name === 'filter.price',
		},
	},
	bypass: isDraft,
	onRequest: visitorGateway,
	// Long enough for the e2e tests to see a source waver more than once
	settle: 40,
	debugDataReads: true,
})
