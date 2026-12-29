import { request } from './request.mjs'

const run = process.argv[2]
const control = 'public, max-age=3600, stale-if-error=86400'

for (const versioned of [false, true]) {
	const key = `${run}-${versioned ? 'versioned' : 'shared'}`
	const params = new URLSearchParams({
		key,
		control,
		...(versioned && { versioned: '1' }),
	})
	for (let i = 0; i < 2; i++) {
		const r = await (await request(`/data?${params}`)).json()
		const { renderedBy } = JSON.parse(r.body)
		console.log(
			key.padEnd(20),
			r.cache,
			`calls=${r.calls} gateway=${r.gateway} renderedBy=${renderedBy.slice(0, 8)}`,
		)
	}
}
