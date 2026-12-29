import type { ReactNode } from 'react'

export default function RootLayout({ children }: { children: ReactNode }) {
	return <main>{children}</main>
}

export const getConfig = async () => ({ render: 'static' }) as const
