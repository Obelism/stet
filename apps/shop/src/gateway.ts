import { createShopifyRequestContext, handleShopifyRoutes } from '@shopify/hydrogen'
import { revalidateTags, revalidationStats } from '@obelism/stet'
import type { GatewayResult } from '@obelism/stet/worker'

import { cartHandlers } from '@/lib/cart/request'
import { shopConfig } from '@/lib/config'
import { env } from '@/lib/env'
import { predictiveSearchHandlers } from '@/lib/search/request'
import { SHOPIFY_ROUTE_TEMPLATES } from '@/lib/shopify/routing'
import { createRequestStorefrontClient } from '@/lib/shopify/storefront/server'
import { callCounts } from '@/lib/stats'

// The two Hydrogen endpoints the storefront calls. Its proxies stay off
const SHOPIFY_PATHS = new Set(['/api/cart', '/api/predictive-search'])

const PRIVATE = { 'Cache-Control': 'private, no-store' }

/** A token derived from the webhook secret, so these routes need no secret of their own. */
async function token(purpose: string) {
	const key = await crypto.subtle.importKey(
		'raw',
		new TextEncoder().encode(env.SHOPIFY_WEBHOOK_SECRET),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign'],
	)
	const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(purpose))
	return Array.from(new Uint8Array(mac), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

const notFound = () => new Response('Not found', { status: 404, headers: PRIVATE })

// One token per purpose, as one route reads and the other purges
const authorized = async (request: Request, purpose: 'stats' | 'revalidate-content') =>
	request.headers.get('Authorization') === `Bearer ${await token(purpose)}`

// Content has no webhook here: this reads it again without waiting for `maxAge`
async function revalidateContent(request: Request) {
	if (request.method !== 'POST' || !(await authorized(request, 'revalidate-content'))) {
		return notFound()
	}
	await revalidateTags(['cms'])
	return new Response(null, { status: 202, headers: PRIVATE })
}

async function stats(request: Request) {
	if (!(await authorized(request, 'stats'))) {
		return notFound()
	}
	return Response.json(
		{ calls: await callCounts(), revalidation: await revalidationStats() },
		{ headers: PRIVATE },
	)
}

// The original's rules, with the sort param of this port
const DISALLOWED = [
	'/cart',
	'/account',
	'/login',
	'/search',
	'/*/cart',
	'/*/account',
	'/*/login',
	'/*/search',
	'/collections/*?*sort_by=',
	'/collections/*?*filter.',
	'/*/collections/*?*sort_by=',
	'/*/collections/*?*filter.',
]

function robots() {
	const rules = shopConfig.site.isIndexable
		? ['Allow: /', ...DISALLOWED.map((path) => `Disallow: ${path}`)]
		: ['Disallow: /']
	return new Response(['User-agent: *', ...rules, ''].join('\n'), {
		headers: { 'Content-Type': 'text/plain', 'Cache-Control': 'public, max-age=3600' },
	})
}

async function shopifyRoute(request: Request) {
	const { country, language } = shopConfig.localization
	const requestContext = createShopifyRequestContext({ i18n: { country, language }, request })
	const response = await handleShopifyRoutes({
		handlers: [cartHandlers, predictiveSearchHandlers],
		request,
		requestContext,
		routeTemplates: SHOPIFY_ROUTE_TEMPLATES,
		storefrontClient: createRequestStorefrontClient(requestContext),
	})
	if (!response) {
		return
	}
	const answer = new Response(response.body, response)
	answer.headers.set('Cache-Control', PRIVATE['Cache-Control'])
	return answer
}

function answer(request: Request) {
	const { pathname } = new URL(request.url)
	if (pathname === '/robots.txt') {
		return robots()
	}
	if (pathname === '/api/stats') {
		return stats(request)
	}
	if (pathname === '/api/revalidate-content') {
		return revalidateContent(request)
	}
	if (SHOPIFY_PATHS.has(pathname)) {
		return shopifyRoute(request)
	}
}

// Assets served without the Worker get the same from `public/_headers`
const FRAMING = ['Content-Security-Policy', "frame-ancestors 'self'"] as const

export async function onRequest(request: Request): Promise<GatewayResult> {
	const response = await answer(request)
	if (!response) {
		return { responseHeaders: new Headers([[...FRAMING]]) }
	}
	response.headers.set(...FRAMING)
	return response
}
