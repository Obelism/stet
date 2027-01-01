import type { PageCache } from '@obelism/stet'
import { Slice } from 'waku'
import { Cart } from '../components/cart.tsx'

export default function CartPage() {
	return (
		<>
			<h1>Cart</h1>
			<Cart>
				<Slice id="cart" lazy fallback={<p>Loading your cart…</p>} />
			</Cart>
		</>
	)
}

export const pageCache = { maxAge: 300, swr: 600 } satisfies PageCache

export const getConfig = async () => ({ render: 'dynamic' }) as const
