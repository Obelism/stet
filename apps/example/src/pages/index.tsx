import { Slice } from 'waku'

export default function HomePage() {
	return (
		<>
			<h1>Static page</h1>
			<Slice id="clock" lazy fallback={<p>Loading the time…</p>} />
		</>
	)
}

export const getConfig = async () => ({ render: 'static' }) as const
