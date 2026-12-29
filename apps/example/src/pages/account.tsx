import { getRequest } from 'waku/router/server'

export default function AccountPage() {
	const user = getRequest()
		.headers.get('cookie')
		?.match(/(?:^|;\s*)user=([\w-]+)/)?.[1]
	return (
		<>
			<h1>Account</h1>
			<p data-testid="user">{`Signed in as: ${user ?? 'nobody'}`}</p>
		</>
	)
}

export const getConfig = async () => ({ render: 'dynamic' }) as const
