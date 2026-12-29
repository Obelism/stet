import { cn } from 'cn'
import type { ReactNode } from 'react'
import { preload } from 'react-dom'

import styles from '@/app/layout.module.css'
import { CartUI } from '@/components/cart/cart-ui'
import { CartProviderWrapper } from '@/components/cart/context'
import { Footer } from '@/components/footer'
import { Nav } from '@/components/nav'
import { SiteSchema } from '@/components/schema/site-schema'
import { getIconUrl, iconConfig, SvgProvider } from '@/lib/icons'

// Static, so it can not load data: see the README of Stet.
export default function RootLayout({ children }: { children: ReactNode }) {
	for (const icon of ['handbag', 'menu', 'search', 'sun-moon'] as const) {
		preload(getIconUrl(icon), { as: 'fetch', crossOrigin: 'anonymous' })
	}
	return (
		<>
			<a href="#main-content" className={cn(styles.skipLink, 'sr-only')}>
				Skip to content
			</a>
			<SiteSchema />
			<SvgProvider config={iconConfig}>
				{/* The cart is per visitor, so the browser fetches it. */}
				<CartProviderWrapper>
					<Nav />
					<main id="main-content" className={styles.main}>
						{children}
					</main>
					<Footer />
					<CartUI />
				</CartProviderWrapper>
			</SvgProvider>
		</>
	)
}

export const getConfig = async () => ({ render: 'static' }) as const
