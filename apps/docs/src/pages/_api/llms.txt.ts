import { getDocs, getHome } from '../../data/content.ts'
import { llmsIndex } from '../../llms.ts'
import { ORIGIN } from '../../site.ts'

export const GET = async () => {
	const home = await getHome()
	return home
		? new Response(llmsIndex(ORIGIN, home, await getDocs()))
		: new Response('Not found', { status: 404 })
}

export const HEAD = GET

export const getConfig = async () => ({ render: 'dynamic' }) as const
