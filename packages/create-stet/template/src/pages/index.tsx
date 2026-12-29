export default function Home() {
	return (
		<main>
			<h1>It works</h1>
			<p>
				This page is built ahead. <a href="/cached">This one is cached</a>.
			</p>
		</main>
	)
}

export const getConfig = async () => ({ render: 'static' }) as const
