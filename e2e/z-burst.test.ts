import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import {
	freshKey,
	get,
	healthy,
	revalidator,
	rolledOut,
	source,
	until,
	webhook,
} from './helpers.ts'

// Runs last: it takes the most out of the purge budget
const PRODUCTS = 300

async function pooled<T, R>(items: T[], size: number, run: (item: T) => Promise<R>) {
	const results: R[] = []
	let next = 0
	await Promise.all(
		Array.from({ length: size }, async () => {
			while (next < items.length) {
				const i = next++
				results[i] = await run(items[i]!)
			}
		}),
	)
	return results
}

before(async () => {
	await healthy()
	await rolledOut()
	await source('config', { limit: 100_000 })
})
after(healthy)

test('a burst of webhooks ends fresh within the purge budget', async () => {
	const prefix = freshKey('burst')
	const keys = Array.from({ length: PRODUCTS }, (_, i) => `${prefix}-${i}`)
	const price = async (key: string) => (await get(`/products/${key}`)).price()

	assert.deepEqual(new Set(await pooled(keys, 10, price)), new Set([10]))
	await pooled(keys, 10, (handle) => source('price', { handle, price: 20 }))
	await until('an idle revalidator', 120, revalidator, (stats) => stats.pending === 0)
	const { calls: before } = await revalidator()

	const started = Date.now()
	const statuses = await pooled(keys, 30, (handle) => webhook({ handle }))
	assert.deepEqual(new Set(statuses), new Set([202]))
	const accepted = Date.now() - started

	let old = keys
	while (old.length) {
		assert.ok(Date.now() - started < 300_000, `${old.length} products never became fresh`)
		const prices = await pooled(old, 10, price)
		old = old.filter((_, i) => prices[i] !== 20)
	}
	const fresh = Date.now() - started

	await until('an empty queue', 300, revalidator, (stats) => stats.pending === 0)
	const calls = (await revalidator()).calls - before
	console.log(
		`burst: ${PRODUCTS} webhooks accepted in ${accepted} ms, all fresh after ${fresh} ms,`,
		`${calls} purge calls, done after ${Date.now() - started} ms`,
	)
	assert.ok(calls <= 12, `${calls} calls is more than the bucket holds`)
	assert.deepEqual(new Set(await pooled(keys, 10, price)), new Set([20]))
})
