import styles from '@/app/not-found.module.css'
import { Meta } from '@/components/seo/meta'
import { Container } from '@/components/ui/container'
import { Link } from '@/components/ui/link'
import { Page } from '@/components/ui/page'

export default function NotFoundPage() {
	return (
		<Page className={styles.page}>
			<Meta title="Page Not Found" noIndex />
			<Container className={styles.container}>
				<div className={styles.content}>
					<h1 className={styles.title}>Page Not Found</h1>
					<p className={styles.description}>
						The link may be incorrect, or the page has been removed.
					</p>
					<Link href="/" className={styles.action}>
						Continue Shopping
					</Link>
				</div>
			</Container>
		</Page>
	)
}

export const getConfig = async () => ({ render: 'static' }) as const
