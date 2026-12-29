import { Fragment } from 'react'
import type { PageProps } from 'waku/router'
import { requestNotFound, requestRedirect } from 'waku/router/server'
import { DocsHeader, Footer } from '../../components/header.tsx'
import { JsonLd } from '../../components/json-ld.tsx'
import { Meta } from '../../components/meta.tsx'
import { Numbers } from '../../components/numbers.tsx'
import { Bridge } from '../../components/preview.tsx'
import { content } from '../../cms/content.ts'
import { movedTo } from '../../cms/reader.ts'
import { bySection, type DocRow } from '../../cms/views.ts'
import { NAME, ORIGIN } from '../../site.ts'
import { socialImage } from '../../social-image.ts'
import { docData } from '../../structured-data.ts'
import styles from '../../styles/docs.module.css'

function Sidebar({ docs, current }: { docs: DocRow[]; current: string }) {
	const link = (doc: DocRow) => (
		<li key={doc.slug}>
			<a href={`/docs/${doc.slug}`} aria-current={doc.slug === current ? 'page' : undefined}>
				{doc.title}
			</a>
		</li>
	)
	return (
		<ul>
			{bySection(docs).map(({ section, rows }) =>
				section ? (
					<li key={rows[0]!.slug}>
						<p className={styles.section}>{section}</p>
						<ul aria-label={section}>{rows.map(link)}</ul>
					</li>
				) : (
					<Fragment key={rows[0]!.slug}>{rows.map(link)}</Fragment>
				),
			)}
		</ul>
	)
}

/** A page that moved is sent on, any other unknown address is not found. */
async function missing(slug: string, redirects: ReturnType<typeof content>['redirects']) {
	const to = movedTo(slug, await redirects())
	if (to) {
		requestRedirect(`/docs/${to}`, 308)
	} else {
		requestNotFound()
	}
	return null
}

export default async function DocPage({ params: { slug }, query }: PageProps<'/docs/[slug]'>) {
	const cms = content(query)
	const docs = await cms.docs()
	const at = docs.findIndex((doc) => doc.slug === slug)
	// Only listed slugs are read, so that made up ones never reach Content
	const doc = at < 0 ? null : await cms.doc(slug)
	if (!doc) {
		return missing(slug, cms.redirects)
	}
	const section = docs[at]!.section
	const previous = docs[at - 1]
	const next = docs[at + 1]
	const image = socialImage(slug, doc.title)
	return (
		<div className="shell">
			<Meta
				title={`${doc.seoTitle || doc.title} · ${NAME}`}
				description={doc.description}
				path={`/docs/${slug}`}
				noindex={doc.noindex}
				image={image}
			/>
			{ORIGIN && <link rel="alternate" type="text/markdown" href={`${ORIGIN}/docs/${slug}.md`} />}
			<JsonLd data={docData(doc, image)} />
			{cms.preview ? <Bridge /> : <Numbers />}
			<link
				rel="preload"
				href="/fonts/GeistSerif-core.woff2"
				as="font"
				type="font/woff2"
				crossOrigin=""
			/>
			<DocsHeader />
			<div className={styles.layout}>
				<nav className={styles.sidebar} aria-label="Docs">
					<Sidebar docs={docs} current={slug} />
				</nav>
				<details className={styles.menu}>
					<summary>
						<span className={styles.current}>
							{section && <>{section} </>}
							<strong>{doc.title}</strong>
						</span>
						<span className={styles.all}>All docs</span>
					</summary>
					<nav aria-label="Docs">
						<Sidebar docs={docs} current={slug} />
					</nav>
				</details>
				<div className={styles.page}>
					<main id="content" tabIndex={-1} className={styles.article}>
						<div className={styles.intro}>
							<h1>{doc.title}</h1>
							{doc.description && <p>{doc.description}</p>}
						</div>
						<div className={styles.prose} dangerouslySetInnerHTML={{ __html: doc.html }} />
						{(previous || next) && (
							<nav className={styles.pager} aria-label="Previous and next">
								{previous && (
									<a href={`/docs/${previous.slug}`} rel="prev" data-numbers-id="docs_previous">
										<span>Previous</span>
										{previous.title}
									</a>
								)}
								{next && (
									<a href={`/docs/${next.slug}`} rel="next" data-numbers-id="docs_next">
										<span>Next</span>
										{next.title}
									</a>
								)}
							</nav>
						)}
					</main>
					<nav className={styles.toc} aria-labelledby="on-this-page">
						<p id="on-this-page">On this page</p>
						<ul>
							{doc.headings.map((heading) => (
								<li key={heading.id} data-depth={heading.depth}>
									<a href={`#${heading.id}`} dangerouslySetInnerHTML={{ __html: heading.text }} />
								</li>
							))}
						</ul>
					</nav>
				</div>
			</div>
			<Footer />
		</div>
	)
}

export const pageCache = { maxAge: 300, swr: 86400 }
export const getConfig = async () => ({ render: 'dynamic' }) as const
