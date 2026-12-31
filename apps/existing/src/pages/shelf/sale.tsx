export default function SalePage() {
	return <h1>The sale shelf</h1>
}

export const getConfig = async () => ({ render: 'dynamic' }) as const
