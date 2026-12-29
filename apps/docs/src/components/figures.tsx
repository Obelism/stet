import type { ComponentType } from 'react'
import type { Figure } from '../cms/views.ts'
import styles from './figures.module.css'

const REQUESTS = 34

/** The bars that render a page, by position: on a wide chart, and on a narrow one of 17. */
const KINDS = [
	{ name: 'Static', detail: 'Built when you deploy', wide: [0, 17], narrow: [0, 17] },
	{ name: 'Cached', detail: 'Rendered, then kept', wide: [0, 8, 17, 26], narrow: [0, 4, 17, 22] },
	{ name: 'Dynamic', detail: 'Rendered every time' },
]

function Pages() {
	return (
		<div
			className={styles.pages}
			role="img"
			aria-label="Requests before and after you deploy version 2. A static page renders once per deploy, a cached page renders now and then, a dynamic page on every request."
		>
			<p className={styles.legend}>
				<span>Rendered</span>
				<span>Served without rendering</span>
			</p>
			<div className={styles.chart}>
				<p className={styles.deploy}>You deploy version 2</p>
				{KINDS.map(({ name, detail, wide, narrow }) => (
					<div key={name} className={styles.kind}>
						<div className={styles.bars}>
							{Array.from({ length: REQUESTS }, (_, at) => (
								<i
									key={at}
									data-wide={!wide || wide.includes(at) || undefined}
									data-narrow={!narrow || narrow.includes(at) || undefined}
								/>
							))}
						</div>
						<p>
							<strong>{name}</strong>
							<span>{detail}</span>
						</p>
					</div>
				))}
			</div>
		</div>
	)
}

const ANSWERS = [200, 500, 500, 200]

function Data() {
	return (
		<table
			className={styles.answers}
			aria-label="What a visitor gets for each answer of the source"
		>
			<thead>
				<tr>
					<th scope="col">Source answers</th>
					<th scope="col">Visitor gets</th>
				</tr>
			</thead>
			<tbody>
				{ANSWERS.map((status, at) => (
					<tr key={at} data-failed={status >= 500 || undefined}>
						<td>
							<code>{status}</code>
						</td>
						<td>
							<span>{status >= 500 ? 'boots, last good value' : 'boots, from the source'}</span>
						</td>
					</tr>
				))}
			</tbody>
		</table>
	)
}

const PATHS = ['/products/boots', '/collections/new', '/', '/products/cap']

function Tags() {
	return (
		<div className={styles.tags}>
			<div>
				<code className={styles.tag}>product:boots</code>
				<svg viewBox="0 0 112 256" preserveAspectRatio="none" aria-hidden="true">
					{[26, 94, 162].map((y) => (
						<path key={y} d={`M0 128C62 128 50 ${y} 112 ${y}`} />
					))}
				</svg>
				<ul>
					{PATHS.map((path, at) => (
						<li key={path} data-purged={at < 3 || undefined}>
							<code>{path}</code>
							<span>{at < 3 ? 'Purged' : 'Stays'}</span>
						</li>
					))}
				</ul>
			</div>
		</div>
	)
}

const BOOTS =
	'M32 12 L58 12 L58 48 Q61 58 76 61 Q92 64 93 77 L30 77 L30 44 Z M28 81 L94 81 L94 89 L54 89 L51 86 L48 86 L48 90 L28 90 Z'

function Images() {
	return (
		<div
			className={styles.images}
			role="img"
			aria-label="One picture in three widths: 1920, 1080 and 640 pixels."
		>
			{[1920, 1080, 640].map((width) => (
				<div key={width}>
					<code>{width}w</code>
					<svg viewBox="0 0 100 100">
						<path d={BOOTS} />
					</svg>
				</div>
			))}
		</div>
	)
}

export const FIGURES: Record<Figure, ComponentType> = {
	pages: Pages,
	data: Data,
	tags: Tags,
	images: Images,
}
