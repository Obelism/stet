import { hardPurge } from '@obelism/stet'
import { exports } from 'cloudflare:workers'
import { isAdmin } from '../../../admin.ts'

// Lets the tests remove data, or only empty the caches to see the KV copy being used
export const POST = async (request: Request) => {
	if (!(await isAdmin(request))) {
		return new Response('Unauthorized', { status: 401 })
	}
	const { tags, evict } = await request.json<{ tags: string[]; evict?: boolean }>()
	if (evict) {
		await exports.Data({ props: { name: '', version: 0, args: '' } }).purge(tags)
		await exports.App({ props: { version: '', host: '' } }).purge(tags)
	} else {
		await hardPurge(tags)
	}
	return new Response(null, { status: 204 })
}
