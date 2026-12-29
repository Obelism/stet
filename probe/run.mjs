import { request } from './request.mjs'

const run = process.argv[2] ?? Math.random().toString(36).slice(2, 8)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const call = async (path, params) => {
	const response = await request(`${path}?${new URLSearchParams(params)}`)
	const text = await response.text()
	try {
		return JSON.parse(text)
	} catch {
		return { error: response.status, text: text.slice(0, 120) }
	}
}

const show = (label, r) =>
	console.log(
		label.padEnd(34),
		r.error
			? JSON.stringify(r)
			: `${r.status} ${String(r.cache).padEnd(11)} age=${r.age} calls=${r.calls} cond=${r.conditional} tags=${r.xTags} ${r.body}`,
	)

const scenario = async (name, control, steps) => {
	const key = `${run}-${name}`
	console.log(`\n# ${name}: ${control}`)
	await steps({
		get: async (label) => show(label, await call('/data', { key, control })),
		set: (patch) => call('/set', { key, patch: JSON.stringify(patch) }),
		invalidate: async () =>
			console.log('invalidate', JSON.stringify(await call('/invalidate', { key }))),
		purge: async () =>
			console.log('purge', JSON.stringify(await call('/purge', { key }))),
	})
}

const SWR =
	'public, max-age=300, stale-while-revalidate=3600, stale-if-error=86400'
const NO_SWR = 'public, max-age=300, stale-if-error=86400'

await scenario('hit', SWR, async ({ get }) => {
	await get('first')
	await get('second')
	await get('third')
})

for (const [name, control] of [
	['invalidate-swr', SWR],
	['invalidate-noswr', NO_SWR],
]) {
	await scenario(name, control, async ({ get, set, invalidate }) => {
		await get('fill')
		await get('hit')
		await set({ value: 2 })
		await invalidate()
		await sleep(1500)
		await get('after invalidate (want 2)')
		await sleep(1500)
		await get('again (want 2)')
		await invalidate()
		await sleep(1500)
		await get('unchanged (want 304 path)')
	})
	await scenario(`${name}-down`, control, async ({ get, set, invalidate }) => {
		await get('fill')
		await get('hit')
		await set({ value: 2, fail: true })
		await invalidate()
		await sleep(1500)
		await get('source down (want stale 1)')
		await sleep(1000)
		await get('still down (want stale 1)')
		await set({ fail: false })
		await get('recovered (want 2)')
		await sleep(1500)
		await get('recovered again (want 2)')
	})
}

await scenario('purge-down', SWR, async ({ get, set, purge }) => {
	await get('fill')
	await set({ value: 2, fail: true })
	await purge()
	await sleep(1500)
	await get('purged + down (expect 503)')
})

await scenario(
	'ttl-swr',
	'public, max-age=3, stale-while-revalidate=60, stale-if-error=600',
	async ({ get, set }) => {
		await get('fill')
		await set({ value: 2 })
		await sleep(5000)
		await get('expired, stale ok')
		await sleep(2000)
		await get('refreshed (want 2)')
		await set({ value: 3, fail: true })
		await sleep(5000)
		await get('expired + down')
		await sleep(1500)
		await get('expired + down again')
	},
)
