import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { calls, freshKey, get, healthy, rolledOut, until } from './helpers.ts'

before(async () => {
	await healthy()
	await rolledOut()
})

// Deploys the last build again, as a new version
test('c: a redeploy re-renders the page without calling the source', async () => {
	const key = freshKey('c')
	const path = `/products/${key}`
	const old = await get(path)
	assert.equal((await get(path)).cache, 'HIT')
	assert.equal(await calls(`product:${key}`), 1)
	assert.ok(old.version, 'no version on the page')
	// The same, for data defined with crossVersion: false
	const pinned = freshKey('c-pinned')
	await get(`/pinned/${pinned}`)
	assert.equal(await calls(`product:${pinned}`), 1)

	execFileSync('npx', ['wrangler', 'deploy'], {
		cwd: fileURLToPath(new URL('../apps/example', import.meta.url)),
		stdio: 'pipe',
	})

	const next = await until(
		'the new version',
		90,
		() => get(path),
		(page) => page.version !== old.version,
	)
	assert.equal(next.status, 200)
	assert.notEqual(next.renderedAt, old.renderedAt)
	assert.equal(next.price(), old.price())
	assert.equal(await calls(`product:${key}`), 1)
	await rolledOut()
	assert.equal((await get(`/pinned/${pinned}`)).price(), 10)
	assert.equal(await calls(`product:${pinned}`), 2, 'data of another deployment was read')
})
