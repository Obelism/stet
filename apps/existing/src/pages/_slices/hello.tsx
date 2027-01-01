import { visitorCookie } from '../../visitor.ts'

export default function Hello() {
	return <p>{`Hello ${visitorCookie('name') ?? 'stranger'}`}</p>
}

export const getConfig = async () => ({ render: 'dynamic' }) as const
