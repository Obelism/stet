import { editable } from '@obelism/content'
import type { Home, HomeBlock } from '../cms/views.ts'
import styles from '../styles/home.module.css'
import { Deploy } from './deploy.tsx'

type Of<Type> = Extract<HomeBlock, { type: Type }>
/** Marks a block for the canvas, in a preview only. */
type Mark = (uid: string) => object

const Highlight = ({ text }: { text: string }) =>
	text && (
		<>
			{' '}
			<span>{text}</span>
		</>
	)

function Hero({ block, mark }: { block: Of<'hero'>; mark: Mark }) {
	return (
		<section className={styles.hero} {...mark(block.uid)}>
			<div className={styles.intro}>
				<h1>
					{block.heading}
					<Highlight text={block.highlight} />
				</h1>
				<p>{block.text}</p>
				<div className={styles.actions}>
					{block.primary && (
						<a className="button" href={block.primary.href} data-numbers-id="hero_primary">
							{block.primary.label}
						</a>
					)}
					{block.secondary && (
						<a
							className="button quiet"
							href={block.secondary.href}
							data-numbers-id="hero_secondary"
						>
							{block.secondary.label}
						</a>
					)}
				</div>
				{block.terminal && (
					<div className={styles.install} dangerouslySetInnerHTML={{ __html: block.terminal }} />
				)}
			</div>
			<div className={styles.visual}>
				<Deploy caption={block.caption} />
			</div>
		</section>
	)
}

function Feature({ block, mark }: { block: Of<'feature'>; mark: Mark }) {
	return (
		<section className={styles.feature} aria-labelledby={block.anchor} {...mark(block.uid)}>
			<div className={styles.words}>
				<h2 id={block.anchor}>
					{block.heading}
					<Highlight text={block.highlight} />
				</h2>
				<p>{block.text}</p>
			</div>
			<div className={styles.samples}>
				{block.samples.map((sample) => (
					<div
						key={sample.uid}
						{...mark(sample.uid)}
						dangerouslySetInnerHTML={{ __html: sample.html }}
					/>
				))}
			</div>
		</section>
	)
}

function Points({ block, mark }: { block: Of<'points'>; mark: Mark }) {
	return (
		<section className={styles.facts} aria-labelledby={block.anchor} {...mark(block.uid)}>
			<h2 id={block.anchor}>
				{block.heading}
				<Highlight text={block.highlight} />
			</h2>
			<div>
				{block.items.map((item) => (
					<div key={item.uid} {...mark(item.uid)}>
						<h3>{item.title}</h3>
						<p>{item.text}</p>
					</div>
				))}
			</div>
		</section>
	)
}

function Closing({ block, mark }: { block: Of<'closing'>; mark: Mark }) {
	return (
		<section className={styles.closing} aria-labelledby={block.anchor} {...mark(block.uid)}>
			<div>
				<h2 id={block.anchor}>{block.heading}</h2>
				{block.text && <p>{block.text}</p>}
			</div>
			{block.button && (
				<a className="button" href={block.button.href} data-numbers-id="closing_button">
					{block.button.label}
				</a>
			)}
		</section>
	)
}

export function Landing({ home, editing }: { home: Home; editing?: boolean }) {
	const mark: Mark = (_uid) => (editing ? editable({ _uid }) : {})
	return home.blocks.map((block) => {
		switch (block.type) {
			case 'hero':
				return <Hero key={block.uid} block={block} mark={mark} />
			case 'feature':
				return <Feature key={block.uid} block={block} mark={mark} />
			case 'points':
				return <Points key={block.uid} block={block} mark={mark} />
			case 'closing':
				return <Closing key={block.uid} block={block} mark={mark} />
		}
	})
}
