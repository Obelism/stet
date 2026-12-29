import type { ReactNode } from 'react'
import { CopyButtons } from '../components/copy.tsx'
import '../styles/global.css'

export default function Layout({ children }: { children: ReactNode }) {
	return (
		<>
			<a className="skip" href="#content">
				Skip to content
			</a>
			{children}
			<CopyButtons />
		</>
	)
}

export const getConfig = async () => ({ render: 'static' }) as const
