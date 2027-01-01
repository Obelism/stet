import type { PageCache } from '@obelism/stet'
import { Suspense } from 'react'
import type { PageProps } from 'waku/router'
import { getFlaky } from '../../data/index.ts'

// Fails to render while the source gives a negative price. No timestamps, so an
// unchanged page renders to the same bytes
async function Price({ id }: { id: string }) {
	const product = await getFlaky({ handle: id })
	if (!product || product.price < 0) {
		throw new Error('Negative price')
	}
	return <p data-testid="price">{`Price: ${product.price}`}</p>
}

export default function FlakyPage({ params: { id } }: PageProps<'/flaky/[id]'>) {
	return (
		<>
			<h1>Flaky</h1>
			<Suspense fallback={<p>Loading…</p>}>
				<Price id={id} />
			</Suspense>
		</>
	)
}

export const pageCache = { maxAge: 5, swr: 20 } satisfies PageCache

export const getConfig = async () => ({ render: 'dynamic' }) as const
