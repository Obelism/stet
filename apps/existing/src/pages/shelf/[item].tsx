export default function ItemPage() {
	return <h1>One item of the shelf</h1>
}

export const getConfig = async () => ({ render: 'dynamic' }) as const
