import type { PageProps } from 'waku/router'
import { requestNotFound } from 'waku/router/server'

import styles from '@/app/collections/[handle]/page.module.css'
import { SeriesStory, seriesStoryHasLeadImage } from '@/components/cms/cms-stories'
import { CollectionResults } from '@/components/collections/browse'
import {
	CollectionBrowseBoundary,
	CollectionLayout,
} from '@/components/collections/collection-page'
import { Meta } from '@/components/seo/meta'
import { resolveBrowseParams } from '@/lib/collections'
import {
	fetchCollectionResults,
	getCollection,
	getCollectionMetadata,
	getCollectionResults,
} from '@/lib/collections/server'

export default async function CollectionPage({
	params: { handle },
	query,
}: PageProps<'/collections/[handle]'>) {
	const collection = await getCollection({ handle })
	if (!collection) {
		return requestNotFound()
	}
	const state = resolveBrowseParams(query)
	const filtered = state.filters.length > 0
	const results = filtered
		? fetchCollectionResults({ handle, state })
		: getCollectionResults({ handle, state })
	const storyId = !state.dataSearch ? collection.id : undefined
	// The LCP: the story's image, or else the first of the grid
	const storyLeads = storyId ? await seriesStoryHasLeadImage(storyId) : false
	return (
		<>
			<Meta {...getCollectionMetadata(collection)} url={`/collections/${handle}`} />
			<CollectionLayout collection={collection} handle={handle}>
				<div className={styles.root}>
					{/* Outside the boundary: arriving after the shell, its CSS is only preloaded */}
					{storyId ? <SeriesStory collectionId={storyId} /> : null}
					<CollectionBrowseBoundary>
						<CollectionResults priority={!storyLeads} results={results} />
					</CollectionBrowseBoundary>
				</div>
			</CollectionLayout>
		</>
	)
}

export const getConfig = async () => ({ render: 'dynamic' }) as const
