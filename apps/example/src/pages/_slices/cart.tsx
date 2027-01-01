import { getRequest } from 'waku/router/server'

// A demo: the visitor can set the cookie to anything. A real app keeps a session
export default function CartSlice() {
	const count = getRequest()
		.headers.get('cookie')
		?.match(/(?:^|;\s*)demo_cart=(\d+)/)?.[1]
	return <p data-testid="cart">{`In your cart: ${count ?? 0}`}</p>
}

export const getConfig = async () => ({ render: 'dynamic' }) as const
