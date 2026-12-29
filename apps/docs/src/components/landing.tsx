import { editable } from '@obelism/content'
import type { ReactNode } from 'react'
import type { Home, HomeBlock } from '../cms/views.ts'
import { NAME } from '../site.ts'
import styles from '../styles/home.module.css'
import { Deploy } from './deploy.tsx'
import { FIGURES } from './figures.tsx'
import { Mark as Logo } from './header.tsx'

type Of<Type> = Extract<HomeBlock, { type: Type }>
/** Marks a block for the canvas, in a preview only. */
type Mark = (uid: string) => object

const Highlight = ({ text }: { text: string }) =>
	text && (
		<>
			{' '}
			<span className={styles.muted}>{text}</span>
		</>
	)

function Hero({ block, mark }: { block: Of<'hero'>; mark: Mark }) {
	return (
		<section className={styles.hero} data-hero {...mark(block.uid)}>
			<div className={styles.intro}>
				<p className={styles.chip}>{NAME}</p>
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
			</div>
			<div className={styles.visual}>
				<Deploy caption={block.caption} />
				{block.terminal && (
					<div className={styles.install} dangerouslySetInnerHTML={{ __html: block.terminal }} />
				)}
			</div>
		</section>
	)
}

function Statement({ block, mark }: { block: Of<'statement'>; mark: Mark }) {
	const words = block.rest.split(/\s+/).filter(Boolean)
	const dotted = words.slice(0, 2).join(' ')
	const after = words.slice(2).join(' ')
	return (
		<section className={styles.statement} {...mark(block.uid)}>
			{(block.heading || block.struck || dotted) && (
				<h2>
					{block.heading && <span>{block.heading}</span>} {block.struck && <s>{block.struck}</s>}{' '}
					{dotted && (
						<span>
							<span className={styles.dotted}>{dotted}</span> {after}
						</span>
					)}
				</h2>
			)}
			{block.text && <p className={styles.aside}>{block.text}</p>}
			{block.note && <p className={styles.note}>{block.note}</p>}
		</section>
	)
}

/** Half a row, beside another of them. */
const isHalf = (block: HomeBlock) =>
	block.type === 'feature' && (block.figure === 'tags' || block.figure === 'images')

function Feature({ block, mark }: { block: Of<'feature'>; mark: Mark }) {
	const Figure = block.figure && FIGURES[block.figure]
	const words = (
		<div className={styles.words}>
			<h2 id={block.anchor}>
				{block.heading}
				<Highlight text={block.highlight} />
			</h2>
			<p>{block.text}</p>
		</div>
	)
	const samples = block.samples.map((sample) => (
		<div key={sample.uid} {...mark(sample.uid)} dangerouslySetInnerHTML={{ __html: sample.html }} />
	))
	const section = (className: string | undefined, children: ReactNode) => (
		<section className={className} aria-labelledby={block.anchor} {...mark(block.uid)}>
			{children}
		</section>
	)
	if (!Figure) {
		return section(
			styles.feature,
			<>
				{words}
				<div className={styles.samples}>{samples}</div>
			</>,
		)
	}
	if (block.figure === 'pages') {
		return section(
			styles.wide,
			<>
				{words}
				<Figure />
			</>,
		)
	}
	if (block.figure === 'data') {
		return (
			<div className={styles.split}>
				{section(
					styles.figured,
					<>
						{words}
						<Figure />
					</>,
				)}
				{samples.length > 0 && <div className={styles.code}>{samples}</div>}
			</div>
		)
	}
	return section(
		styles.half,
		<>
			{words}
			<div className={styles.slot}>
				<Figure />
			</div>
		</>,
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
			<span className={styles.badge}>
				<Logo />
			</span>
			<div>
				<h2 id={block.anchor}>{block.heading}</h2>
				{block.text && <p>{block.text}</p>}
			</div>
			{(block.button || block.secondary) && (
				<div className={styles.actions}>
					{block.button && (
						<a className="button" href={block.button.href} data-numbers-id="closing_button">
							{block.button.label}
						</a>
					)}
					{block.secondary && (
						<a
							className="button quiet"
							href={block.secondary.href}
							data-numbers-id="closing_secondary"
						>
							{block.secondary.label}
						</a>
					)}
				</div>
			)}
		</section>
	)
}

export function Landing({ home, editing }: { home: Home; editing?: boolean }) {
	const mark: Mark = (_uid) => (editing ? editable({ _uid }) : {})
	const render = (block: HomeBlock) => {
		switch (block.type) {
			case 'hero':
				return <Hero key={block.uid} block={block} mark={mark} />
			case 'statement':
				if (
					!editing &&
					!(block.heading || block.struck || block.rest || block.text || block.note)
				) {
					return null
				}
				return <Statement key={block.uid} block={block} mark={mark} />
			case 'feature':
				return <Feature key={block.uid} block={block} mark={mark} />
			case 'points':
				return <Points key={block.uid} block={block} mark={mark} />
			case 'closing':
				return <Closing key={block.uid} block={block} mark={mark} />
		}
	}
	const rows: HomeBlock[][] = []
	for (const block of home.blocks) {
		const last = rows.at(-1)
		if (last?.length === 1 && isHalf(block) && isHalf(last[0]!)) {
			last.push(block)
		} else {
			rows.push([block])
		}
	}
	return rows.map((row) =>
		isHalf(row[0]!) ? (
			<div key={row[0]!.uid} className={styles.pair}>
				{row.map(render)}
			</div>
		) : (
			render(row[0]!)
		),
	)
}
