import type { PageCache } from '@obelism/stet'
import type { PageProps } from 'waku/router'
import { getPinned } from '../../data/index.ts'

export default async function PinnedPage({ params: { id } }: PageProps<'/pinned/[id]'>) {
	const product = await getPinned({ handle: id })
	return <p data-testid="price">{`Price: ${product?.price}`}</p>
}

export const pageCache = { maxAge: 300, swr: 600 } satisfies PageCache

export const getConfig = async () => ({ render: 'dynamic' }) as const
