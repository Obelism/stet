export default function Clock() {
	return <p data-testid="clock">Rendered at {new Date().toISOString()}</p>
}

export const getConfig = async () => ({ render: 'dynamic' }) as const
