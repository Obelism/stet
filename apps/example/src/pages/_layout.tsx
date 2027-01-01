import type { ReactNode } from 'react'
import { Link } from 'waku'
import '../styles.css'

export default function RootLayout({ children }: { children: ReactNode }) {
	return (
		<>
			<nav>
				<Link to="/">Home</Link>
				<Link to="/products/tee">Tee</Link>
				<Link to="/collections/tee">Collection</Link>
				<Link to="/account">Account</Link>
				<Link to="/cart">Cart</Link>
			</nav>
			<main>{children}</main>
		</>
	)
}

export const getConfig = async () => ({ render: 'static' }) as const
