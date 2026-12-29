import { Footer, Header } from '../components/header.tsx'
import { Meta } from '../components/meta.tsx'
import { NAME } from '../site.ts'
import styles from '../styles/docs.module.css'

export default function NotFoundPage() {
	return (
		<div className="shell">
			<Meta title={`Page not found · ${NAME}`} description="There is no page at this address." />
			<Header />
			<main id="content" tabIndex={-1} className={styles.missing}>
				<h1>Page not found.</h1>
				<p>There is no page at this address.</p>
				<a className="button" href="/">
					Go to the start
				</a>
			</main>
			<Footer />
		</div>
	)
}

export const getConfig = async () => ({ render: 'static' }) as const
