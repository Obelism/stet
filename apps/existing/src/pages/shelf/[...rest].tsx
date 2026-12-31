export default function RestPage() {
	return <h1>Deeper in the shelf</h1>
}

export const getConfig = async () => ({ render: 'dynamic' }) as const
