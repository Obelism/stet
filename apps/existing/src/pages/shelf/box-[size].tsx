export default function BoxPage() {
	return <h1>A box of the shelf</h1>
}

export const getConfig = async () => ({ render: 'dynamic' }) as const
