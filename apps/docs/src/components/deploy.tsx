import type { CSSProperties } from 'react'
import styles from './deploy.module.css'

// Stage pixels, of a camera at azimuth -31°, elevation 37° and distance 3400
const PITCH = 268
const CARD = 226

const ITEMS = [
	{
		name: 'boots',
		dots: 9,
		shape:
			'M32 12 L58 12 L58 48 Q61 58 76 61 Q92 64 93 77 L30 77 L30 44 Z M28 81 L94 81 L94 89 L54 89 L51 86 L48 86 L48 90 L28 90 Z',
	},
	{
		name: 'cap',
		dots: 5,
		shape: 'M14 64 Q14 28 47 28 Q77 28 80 58 Q98 60 98 70 Q98 74 92 74 L14 74 Z',
	},
	{
		name: 'tee',
		dots: 5,
		shape:
			'M30 18 L42 14 Q50 24 58 14 L70 18 L90 34 L79 48 L70 42 L70 86 L30 86 L30 42 L21 48 L10 34 Z',
	},
	{
		name: 'bag',
		dots: 6,
		shape:
			'M22 38 L34 38 Q34 13 50 13 Q66 13 66 38 L78 38 L84 88 L16 88 Z M40 38 L60 38 Q60 20 50 20 Q40 20 40 38 Z',
	},
]

const at = (x: number, y = 0, z = 0, i?: number) =>
	({ '--x': x, '--y': y, '--z': z, '--i': i }) as CSSProperties

/** Flat layers, stacked into something with thickness. */
const layers = (count: number, step: number) =>
	Array.from({ length: count }, (_, index) => (
		<i key={index} className={styles.layer} style={at(0, 0, index * step + 0.5)} />
	))

/** A deploy: version 1's pages are struck out, version 2's render from data that stays. */
export function Deploy({ caption }: { caption: string }) {
	return (
		<figure className={styles.figure}>
			<div className={styles.scene} aria-hidden="true">
				<div className={styles.stage}>
					<div className={styles.floor} style={at(-46, -46)} />
					<div className={styles.data}>
						{ITEMS.map(({ name, dots }, index) => (
							<div key={name} className={styles.slab} style={at(index * PITCH)}>
								{layers(12, 4.5)}
								<div className={styles.top} style={at(0, 0, 54)}>
									<span style={{ '--dots': dots } as CSSProperties}>{name}</span>
								</div>
							</div>
						))}
					</div>
					<div className={styles.feeds}>
						{ITEMS.flatMap(({ name }, index) =>
							[0.3, 0.5, 0.7].map((across) => (
								<i key={name + across} style={at(index * PITCH + CARD * across, 120, 268, index)} />
							)),
						)}
					</div>
					<div className={styles.versionTwo}>
						{ITEMS.map(({ name, shape }, index) => (
							<div key={name} className={styles.card} style={at(index * PITCH, 0, 268, index)}>
								{layers(4, 3)}
								<div className={styles.page} style={at(0, 0, 12)}>
									<span>
										<svg viewBox="0 0 100 100">
											<path fillRule="evenodd" d={shape} />
										</svg>
									</span>
									<i />
									<i />
									<code>/{name}</code>
									<b />
								</div>
							</div>
						))}
					</div>
					<div className={styles.versionOne}>
						{ITEMS.map(({ name }, index) => (
							<svg
								key={name}
								className={styles.ghost}
								style={at(index * PITCH, 0, 520, index)}
								viewBox="0 0 226 286"
							>
								<rect width="226" height="286" rx="18" />
								<rect x="12" y="12" width="202" height="150" rx="10" />
								<line x1="-14" y1="177" x2="240" y2="109" />
							</svg>
						))}
					</div>
				</div>
			</div>
			<span className={styles.one} aria-hidden="true">
				<s>Version 1</s>
				<span>Version 1</span>
			</span>
			<span className={styles.two} aria-hidden="true">
				Version 2
			</span>
			<span className={styles.stands} aria-hidden="true">
				Data
			</span>
			<label className={styles.pause} title="Pause animation">
				<input type="checkbox" className="visually-hidden" />
				<span className="visually-hidden">Pause animation</span>
			</label>
			{caption && <figcaption className="visually-hidden">{caption}</figcaption>}
		</figure>
	)
}
