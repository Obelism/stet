import { updateTags } from '@obelism/stet'

// A real app checks who may save
export const POST = async (request: Request) => {
	const { paths } = await request.json<{ paths: string[] }>()
	await updateTags(paths.map((path) => `page:${path}`))
	return new Response(null, { status: 204 })
}
