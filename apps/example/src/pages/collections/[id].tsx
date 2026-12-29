import { env } from 'cloudflare:workers'
import { Link } from 'waku'
import type { PageProps } from 'waku/router'
import { getCollection } from '../../data/index.ts'

export default async function CollectionPage({ params: { id } }: PageProps<'/collections/[id]'>) {
	const collection = await getCollection({ id })
	return (
		<>
			<h1>{collection.title}</h1>
			<ul>
				{collection.products.map((product) => (
					<li key={product.handle}>
						<Link to={`/products/${product.handle}`}>{product.title}</Link>:{' '}
						<span data-testid={`price-${product.handle}`}>{`Price: ${product.price}`}</span>
					</li>
				))}
			</ul>
			<p data-testid="rendered" data-version={env.VERSION.id} data-at={Date.now()}>
				Rendered {new Date().toISOString()}
			</p>
		</>
	)
}

export const getConfig = async () => ({ render: 'dynamic' }) as const
