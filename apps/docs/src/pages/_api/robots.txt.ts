import { robots } from '../../robots.ts'
import { ORIGIN } from '../../site.ts'

export const GET = async () => new Response(robots(ORIGIN))

export const getConfig = async () => ({ render: 'static' }) as const
