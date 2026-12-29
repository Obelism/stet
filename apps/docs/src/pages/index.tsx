import type { PageProps } from 'waku/router'
import { requestNotFound } from 'waku/router/server'
import { content } from '../cms/content.ts'
import { Footer, Header } from '../components/header.tsx'
import { JsonLd } from '../components/json-ld.tsx'
import { Landing } from '../components/landing.tsx'
import { Meta } from '../components/meta.tsx'
import { Numbers } from '../components/numbers.tsx'
import { LiveLanding } from '../components/preview.tsx'
import { homeData } from '../structured-data.ts'
import styles from '../styles/home.module.css'

export default async function HomePage({ query }: PageProps<'/'>) {
	const cms = content(query)
	const shown = await cms.home()
	if (!shown) {
		requestNotFound()
		return null
	}
	const { home, live } = shown
	return (
		<div className="shell">
			<Meta title={home.title} description={home.description} path="/" />
			<JsonLd data={homeData(home)} />
			{!cms.preview && <Numbers />}
			<Header />
			<main id="content" tabIndex={-1} className={styles.main}>
				{live ? <LiveLanding {...live} /> : <Landing home={home} />}
			</main>
			<Footer wordmark />
		</div>
	)
}

export const pageCache = { maxAge: 300, swr: 86400 }
export const getConfig = async () => ({ render: 'dynamic' }) as const
