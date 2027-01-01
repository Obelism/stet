import { Slice } from 'waku'

export default function Greeting() {
	return <Slice id="hello" lazy fallback={<p>Loading your name</p>} />
}

export const pageCache = { maxAge: 300, swr: 600 }

export const getConfig = async () => ({ render: 'dynamic' }) as const
