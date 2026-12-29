import { CartPageContent } from '@/components/cart/cart-page'
import { Meta } from '@/components/seo/meta'

export default function CartPage() {
	return (
		<>
			<Meta title="Cart" noIndex />
			<CartPageContent />
		</>
	)
}

export const getConfig = async () => ({ render: 'static' }) as const
