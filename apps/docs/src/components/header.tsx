import { GITHUB, NAME } from '../site.ts'
import styles from './header.module.css'

export function Mark() {
	return (
		<svg className={styles.mark} viewBox="14 14 36 36" aria-hidden="true">
			<path d="M28.48 14.4h7.04v35.2h-7.04z M14.4 28.48h35.2v7.04H14.4z" />
			<circle cx="21.44" cy="21.44" r="4.58" />
			<circle cx="42.56" cy="21.44" r="4.58" />
			<circle cx="21.44" cy="42.56" r="4.58" />
			<circle cx="42.56" cy="42.56" r="4.58" />
		</svg>
	)
}

export function Header() {
	return (
		<header className={styles.header}>
			<a className={styles.home} href="/">
				<Mark />
				<span>{NAME}</span>
			</a>
			<nav aria-label="Main">
				<a href="/docs/getting-started">Docs</a>
				<a href={GITHUB} data-numbers-id="header_github">
					GitHub
				</a>
			</nav>
		</header>
	)
}

export function DocsHeader() {
	return (
		<header className={styles.docs}>
			<a className={styles.lockup} href="/">
				<picture>
					<source srcSet="/obelism-wordmark-on-dark.svg" media="(prefers-color-scheme: dark)" />
					<img src="/obelism-wordmark.svg" alt="Obelism" width="104" height="24" />
				</picture>
				<span>{NAME}</span>
			</a>
			<nav aria-label="Main">
				<a className={styles.wide} href="/docs/getting-started" aria-current="true">
					Docs
				</a>
				<a href={GITHUB} data-numbers-id="header_github">
					GitHub
				</a>
			</nav>
		</header>
	)
}

export function Footer() {
	return (
		<footer className={styles.footer}>
			<a href="https://obelism.studio">Obelism</a>
			<a href="/docs/getting-started">Docs</a>
			<a href={GITHUB} data-numbers-id="footer_github">
				GitHub
			</a>
		</footer>
	)
}
