import type { PageCache } from '@obelism/stet'
import { getTime } from '../data/time'

export default async function Cached() {
	return (
		<main>
			<h1>Cached</h1>
			<p>Read at {await getTime()}</p>
		</main>
	)
}

/** Fresh for a minute, then served while a new one is rendered. */
export const pageCache = { maxAge: 60, swr: 600 } satisfies PageCache

export const getConfig = async () => ({ render: 'dynamic' }) as const
