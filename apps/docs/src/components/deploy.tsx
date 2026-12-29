import styles from './deploy.module.css'

const ITEMS = ['boots', 'cap', 'tee', 'bag']

/** A deploy: cached pages empty and render again, from data that stays. No JavaScript. */
export function Deploy({ caption }: { caption: string }) {
	return (
		<figure className={styles.figure}>
			<div className={styles.stage} aria-hidden="true">
				<div className={styles.versions}>
					<span className={styles.before}>Version 1 is live</span>
					<span className={styles.after}>You deploy version 2</span>
				</div>
				<p className={styles.label}>Cached pages</p>
				<ul>
					{ITEMS.map((item) => (
						<li key={item} className={styles.page}>
							<span className={styles.fill}>
								<i />
								<i />
								<i />
							</span>
							<code>/{item}</code>
						</li>
					))}
				</ul>
				<ul className={styles.feeds}>
					{ITEMS.map((item) => (
						<li key={item} />
					))}
				</ul>
				<ul>
					{ITEMS.map((item) => (
						<li key={item}>
							<code className={styles.data}>{item}</code>
							{/* Stet: the proofreader's dots under what stands */}
							<svg className={styles.stet}>
								<line x1="12%" y1="50%" x2="88%" y2="50%" />
							</svg>
						</li>
					))}
				</ul>
				<p className={styles.label}>Data</p>
			</div>
			<figcaption>{caption}</figcaption>
			<label className={styles.pause}>
				<input type="checkbox" className="visually-hidden" />
				Pause animation
			</label>
		</figure>
	)
}
