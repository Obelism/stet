import styles from '@/app/collections/page.module.css'
import { CollectionCard } from '@/components/collections/collection-card'
import { Meta } from '@/components/seo/meta'
import { Container } from '@/components/ui/container'
import { Page } from '@/components/ui/page'
import { Sections } from '@/components/ui/sections'
import { getCollectionsListing } from '@/lib/collections/server'

export default async function CollectionsPage() {
	const collections = await getCollectionsListing({})
	const viewCollectionLabel = 'View this series'
	return (
		<Page className={styles.page}>
			<Meta
				title="Series"
				description="Six bodies of work, each available as archival prints."
				url="/collections"
			/>
			<Container>
				<Sections>
					<h1 className={styles.title}>Series</h1>

					{collections.length > 0 ? (
						<div className={styles.grid}>
							{collections.map((collection, index) => (
								<CollectionCard
									key={collection.handle}
									collection={collection}
									priority={index === 0}
									viewCollectionLabel={viewCollectionLabel}
								/>
							))}
						</div>
					) : (
						<p className={styles.empty}>No series yet.</p>
					)}
				</Sections>
			</Container>
		</Page>
	)
}

export const getConfig = async () => ({ render: 'dynamic' }) as const
