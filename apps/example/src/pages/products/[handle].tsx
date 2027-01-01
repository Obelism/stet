import type { PageCache } from '@obelism/stet'
import { env } from 'cloudflare:workers'
import { Link } from 'waku'
import type { PageProps } from 'waku/router'
import { requestNotFound } from 'waku/router/server'
import { Counter } from '../../components/counter.tsx'
import { Visitor } from '../../components/visitor.tsx'
import { getProduct } from '../../data/index.ts'

export default async function ProductPage({ params: { handle } }: PageProps<'/products/[handle]'>) {
	const product = await getProduct({ handle })
	if (!product) {
		return requestNotFound()
	}
	return (
		<>
			<h1>{product.title}</h1>
			<p data-testid="price">Price: {product.price}</p>
			<p data-testid="rendered" data-version={env.VERSION.id} data-at={Date.now()}>
				Rendered {new Date().toISOString()}
			</p>
			<Counter />
			<Visitor />
			<p>
				<Link to={`/collections/${handle}`}>In collection</Link>
			</p>
		</>
	)
}

export const pageCache = { maxAge: 300, swr: 600 } satisfies PageCache

export const getConfig = async () => ({ render: 'dynamic' }) as const
