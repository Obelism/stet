import type { MiddlewareHandler } from 'hono'
import { getCookie, setCookie } from 'hono/cookie'

// As a page and as its navigation payload
const DASHBOARD = /^\/(RSC\/R\/)?dashboard(\/|\.txt$|$)/
const MEMBERS = /^\/(RSC\/R\/)?members(\.txt)?$/
const OFFERS = /^\/(RSC\/R\/)?offers(\.txt)?$/

export const middleware: MiddlewareHandler = async (c, next) => {
	if (c.req.path === '/.well-known/health') {
		return c.json({ ok: true })
	}
	const { method, url, headers } = c.req.raw
	// The tests ask what the app got. It has the cookies, so never when deployed
	const seen = c.env?.TEST_ECHO && {
		method,
		url,
		headers: Object.fromEntries(headers),
		body: await c.req.raw.clone().text(),
	}
	// Answers of its own on covered paths: one for this visitor, one for everyone
	if (c.req.path === '/token' || c.req.path === '/stamp') {
		return c.text(
			crypto.randomUUID(),
			200,
			c.req.path === '/token' ? { 'Cache-Control': 'private, no-store' } : {},
		)
	}
	// Stands for a real session check
	const session = getCookie(c, 'session')
	if (!session && DASHBOARD.test(c.req.path)) {
		return c.text('Sign in first', 401)
	}
	if (OFFERS.test(c.req.path)) {
		c.header('Cache-Control', 'no-store')
	}
	if (c.req.header('accept')?.includes('text/markdown')) {
		c.res = c.text(`# ${c.req.path}\n`, 200, { 'Content-Type': 'text/markdown; charset=utf-8' })
	} else {
		await next()
	}
	if (MEMBERS.test(c.req.path)) {
		c.res.headers.set('Cache-Control', 'no-store')
	}
	if (session) {
		setCookie(c, 'session', session, {
			path: '/',
			httpOnly: true,
			secure: true,
			sameSite: 'Lax',
			maxAge: 3600,
		})
	}
	if (seen) {
		c.res.headers.set('X-Seen', JSON.stringify(seen))
	}
}
