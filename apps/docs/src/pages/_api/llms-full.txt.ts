import { getHome, getSources } from '../../data/content.ts'
import { llmsFull } from '../../llms.ts'
import { ORIGIN } from '../../site.ts'

export const GET = async () => {
	const home = await getHome()
	return home
		? new Response(llmsFull(ORIGIN, home, await getSources()))
		: new Response('Not found', { status: 404 })
}

export const HEAD = GET

export const getConfig = async () => ({ render: 'dynamic' }) as const
