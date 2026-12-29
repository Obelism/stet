import { parse } from 'hono/utils/cookie'
import { getRequest } from 'waku/router/server'

/** A cookie of the visitor. A page rendered for the cache never has one. */
export const visitorCookie = (name: string): string | undefined =>
	parse(getRequest().headers.get('cookie') ?? '', name)[name]
