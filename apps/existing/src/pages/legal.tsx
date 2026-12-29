export default function LegalPage() {
	return <h1>Legal, rendered at build time</h1>
}

export const getConfig = async () => ({ render: 'static' }) as const
