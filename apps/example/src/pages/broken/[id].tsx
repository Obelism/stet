import type { PageCache } from '@obelism/stet'
import { Suspense } from 'react'
import type { PageProps } from 'waku/router'

async function Broken({ id }: { id: string }): Promise<never> {
	await new Promise((resolve) => setTimeout(resolve, 200))
	throw new Error(`Broken on purpose: ${id}`)
}

export default function BrokenPage({ params: { id } }: PageProps<'/broken/[id]'>) {
	return (
		<>
			<h1>Broken</h1>
			<Suspense fallback={<p>Loading…</p>}>
				<Broken id={id} />
			</Suspense>
		</>
	)
}

export const pageCache = { maxAge: 300, swr: 600 } satisfies PageCache

export const getConfig = async () => ({ render: 'dynamic' }) as const
