import { revalidateTags, revalidationStats } from '@obelism/stet'
import { isAdmin } from '../../../admin.ts'

const unauthorized = () => new Response('Unauthorized', { status: 401 })

export const GET = async (request: Request) =>
	(await isAdmin(request)) ? Response.json(await revalidationStats()) : unauthorized()

export const POST = async (request: Request) => {
	if (!(await isAdmin(request))) {
		return unauthorized()
	}
	const { tags } = await request.json<{ tags: string[] }>()
	await revalidateTags(tags)
	return new Response(null, { status: 202 })
}
