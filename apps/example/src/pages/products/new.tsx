import { getRequest } from 'waku/router/server'

export default function NewProductPage() {
	const user = getRequest()
		.headers.get('cookie')
		?.match(/(?:^|;\s*)user=([\w-]+)/)?.[1]
	return (
		<>
			<h1>New product</h1>
			<p data-testid="user">{`Draft by: ${user ?? 'nobody'}`}</p>
		</>
	)
}

export const getConfig = async () => ({ render: 'dynamic' }) as const
