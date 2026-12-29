import { revalidateTags } from '@obelism/stet'
import { env } from 'cloudflare:workers'

export const POST = async (request: Request) => {
	if (
		!env.PUBLISH_TOKEN ||
		request.headers.get('Authorization') !== `Bearer ${env.PUBLISH_TOKEN}`
	) {
		return new Response('Unauthorized', { status: 401 })
	}
	const { paths } = await request.json<{ paths: string[] }>()
	await revalidateTags(paths.map((path) => `page:${path}`))
	return new Response(null, { status: 202 })
}
