import { env } from 'cloudflare:workers'

const digest = (value: string) => crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))

export async function isAdminToken(token: string) {
	const [given, expected] = await Promise.all(
		[token, env.ADMIN_TOKEN].map(async (value) => new Uint8Array(await digest(value))),
	)
	return !!env.ADMIN_TOKEN && given!.every((byte, i) => byte === expected![i])
}

export const isAdmin = (request: Request) =>
	isAdminToken(request.headers.get('Authorization')?.replace(/^Bearer /, '') ?? '')
