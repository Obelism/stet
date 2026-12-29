import { visitorCookie } from '../visitor.ts'

export default function DashboardPage() {
	const user = visitorCookie('session')
	// The middleware goes by path, so the page checks too
	return <h1>{user ? `Dashboard of ${user}` : 'Sign in first'}</h1>
}

export const getConfig = async () => ({ render: 'dynamic' }) as const
