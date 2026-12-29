export default function Home() {
	return (
		<main>
			<h1>It works</h1>
			<p>This page is built ahead.</p>
		</main>
	)
}

export const getConfig = async () => ({ render: 'static' }) as const
