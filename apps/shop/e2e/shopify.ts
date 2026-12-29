// The test store, through the Admin API to change it and the Storefront API to see
// how long Shopify itself takes to show a change.
import { appendFileSync } from 'node:fs'

process.loadEnvFile(new URL('../.env.local', import.meta.url))

const API_VERSION = '2026-07'
const domain = process.env.NEXT_PUBLIC_SHOPIFY_STORE_DOMAIN!

let token: Promise<string> | undefined

async function adminToken() {
	const response = await fetch(`https://${domain}/admin/oauth/access_token`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams({
			grant_type: 'client_credentials',
			client_id: process.env.SHOPIFY_ADMIN_CLIENT_ID!,
			client_secret: process.env.SHOPIFY_ADMIN_CLIENT_SECRET!,
		}),
	})
	if (!response.ok) {
		throw new Error(`Admin token: ${response.status}`)
	}
	return ((await response.json()) as { access_token: string }).access_token
}

async function graphql<T>(
	url: string,
	headers: Record<string, string>,
	query: string,
	variables?: object,
): Promise<T> {
	for (let attempt = 0; ; attempt++) {
		const response = await fetch(url, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', ...headers },
			body: JSON.stringify({ query, variables }),
		})
		const body = (await response.json()) as {
			data?: T
			errors?: Array<{ message: string; extensions?: { code?: string } }>
		}
		if (body.errors?.[0]?.extensions?.code === 'THROTTLED' && attempt < 10) {
			await new Promise((resolve) => setTimeout(resolve, 2000))
			continue
		}
		if (body.errors?.length || !body.data) {
			throw new Error(`Shopify: ${body.errors?.[0]?.message ?? response.status}`)
		}
		return body.data
	}
}

export async function admin<T>(query: string, variables?: object) {
	token ??= adminToken()
	return graphql<T>(
		`https://${domain}/admin/api/${API_VERSION}/graphql.json`,
		{ 'X-Shopify-Access-Token': await token },
		query,
		variables,
	)
}

export const storefront = <T>(query: string, variables?: object) =>
	graphql<T>(
		`https://${domain}/api/${API_VERSION}/graphql.json`,
		{
			'X-Shopify-Storefront-Access-Token': process.env.NEXT_PUBLIC_SHOPIFY_STOREFRONT_ACCESS_TOKEN!,
		},
		query,
		variables,
	)

/** Every change to the store is written down. */
export function logChange(change: string) {
	const line = `${new Date().toISOString()} ${change}\n`
	appendFileSync(new URL('./store-changes.log', import.meta.url), line)
}

/** Fails on the user errors a mutation reports in its result. */
export async function mutate(change: string, query: string, variables: object) {
	const data = await admin<Record<string, any>>(query, variables)
	const result = Object.values(data)[0]
	const errors = result.userErrors ?? result.mediaUserErrors
	if (errors?.length) {
		throw new Error(`${change}: ${errors[0].message}`)
	}
	logChange(change)
	return result
}
