import type { ReactNode } from 'react'

import '@/styles/fonts.css'
import '@/app/globals.css'
import styles from '@/app/layout.module.css'
import { CartStandardActionsScript } from '@/components/cart/standard-actions'
import { ThemeScript } from '@/components/theme/theme-script'
import { shopConfig } from '@/lib/config'

export default function Root({ children }: { children: ReactNode }) {
	return (
		// The theme head script marks <html> with the visitor's theme before hydration.
		<html lang={shopConfig.localization.locale} suppressHydrationWarning>
			<head>
				<meta charSet="utf-8" />
				<meta name="viewport" content="width=device-width, initial-scale=1" />
				<meta name="theme-color" content="#f7f5f0" media="(prefers-color-scheme: light)" />
				<meta name="theme-color" content="#161513" media="(prefers-color-scheme: dark)" />
				<link rel="icon" href="/favicon.ico" sizes="any" />
				<link rel="icon" href="/icon.svg" type="image/svg+xml" />
				<link rel="apple-touch-icon" href="/apple-icon.png" />
				<ThemeScript />
				<CartStandardActionsScript />
			</head>
			<body className={styles.body}>{children}</body>
		</html>
	)
}

export const getConfig = async () => ({ render: 'static' }) as const
