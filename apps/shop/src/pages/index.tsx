import styles from '@/app/page.module.css'
import { CmsBody } from '@/components/cms/cms-body'
import { CmsEntry } from '@/components/cms/cms-entry'
import { ProductsGrid } from '@/components/product/products-grid'
import { Meta } from '@/components/seo/meta'
import { Container } from '@/components/ui/container'
import { Page } from '@/components/ui/page'
import { HOME_PATH, leadImage, resolveBlocks } from '@/lib/cms'
import { getCmsPage } from '@/lib/cms/server'
import { shopConfig } from '@/lib/config'

export default async function HomePage() {
	const published = await getCmsPage(HOME_PATH)
	// The LCP: an image at the top of the header, or else the first of the grid
	const headerLeads = !!published && leadImage(resolveBlocks(published.fields.body)) !== undefined
	return (
		<Page className={styles.page}>
			<Meta
				title={published?.fields.title ?? 'Work'}
				description={published?.fields.description ?? shopConfig.site.description}
				url="/"
			/>
			<Container className={styles.container}>
				<header className={styles.header}>
					<CmsEntry published={published}>
						{(entry) => <CmsBody entry={entry} introHeading="h1" priorityImage />}
					</CmsEntry>
				</header>
				<ProductsGrid priority={!headerLeads} limit={100} />
			</Container>
		</Page>
	)
}

export const getConfig = async () => ({ render: 'dynamic' }) as const
