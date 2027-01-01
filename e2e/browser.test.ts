import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { after, before, test } from 'node:test'
import { APP, freshKey, get, healthy, rolledOut, sleep, source, until } from './helpers.ts'

const browser = (...args: string[]) =>
	execFileSync('agent-browser', ['--session', 'stet', ...args], { encoding: 'utf8' }).trim()

const evaluate = <T>(script: string): T => JSON.parse(browser('eval', script))

const payloadRequests = () =>
	evaluate<string[]>(
		`performance.getEntriesByType('resource').map((entry) => entry.name).filter((name) => name.includes('/RSC/'))`,
	)

const text = () => evaluate<string>('document.body.innerText')

async function waitFor(what: string, expected: RegExp) {
	for (let i = 0; i < 40; i++) {
		if (expected.test(text())) {
			return
		}
		await sleep(250)
	}
	assert.fail(`${what} never appeared:\n${text()}`)
}

const assertNoErrors = () => {
	assert.equal(browser('errors'), '')
	assert.doesNotMatch(browser('console'), /hydrat|\[error\]|Minified React error/i)
}

before(async () => {
	await healthy()
	await rolledOut()
})
after(() => {
	browser('close')
})

test('h: hydration with a tracking param, and client navigation', async () => {
	const key = freshKey('h')
	browser('open', `${APP}/products/${key}?utm_source=x`)
	await waitFor('the product', new RegExp(`Product ${key}`))
	await sleep(3000)
	assertNoErrors()
	const initial = payloadRequests()
	console.log('h: payload requests while hydrating', JSON.stringify(initial))
	assert.ok(initial.length <= 1, 'refetch loop')

	browser('click', '[data-testid=counter]')
	await waitFor('a working button', /Clicked 1/)
	assert.equal(evaluate('location.search'), '?utm_source=x')

	evaluate('window.sameDocument = true')
	browser('click', `main a[href="/collections/${key}"]`)
	await waitFor('the collection', new RegExp(`Collection ${key}`))
	browser('click', `main a[href="/products/${key}-mug"]`)
	await waitFor('the mug', new RegExp(`Product ${key}-mug`))
	browser('click', 'nav a[href="/account"]')
	await waitFor('the account', /Signed in as: nobody/)
	browser('click', 'nav a[href="/"]')
	await waitFor('the lazy slice', /Rendered at/)
	assert.equal(evaluate('window.sameDocument'), true, 'a navigation reloaded the document')
	assertNoErrors()
	console.log('h: payload requests in total', JSON.stringify(payloadRequests()))

	browser('open', `${APP}/collections/${key}?sort=price&utm_source=x`)
	await waitFor('the collection', new RegExp(`Collection ${key}`))
	await sleep(2000)
	assertNoErrors()
})

test('a server action revalidates a tag', async () => {
	const key = freshKey('action')
	const path = `/products/${key}`
	assert.equal((await get(path)).price(), 10)
	await source('price', { handle: key, price: 31 })
	assert.equal((await get(path)).price(), 10)

	const submit = async (token: string, expected: RegExp) => {
		browser('open', `${APP}/tools`)
		await sleep(2000)
		browser('fill', 'input[name=token]', token)
		browser('fill', 'input[name=handle]', key)
		browser('click', 'button[type=submit]')
		await waitFor('the result of the action', expected)
	}
	await submit('wrong', /Unauthorized/)
	await sleep(3000)
	assert.equal((await get(path)).price(), 10)

	await submit(process.env.ADMIN_TOKEN!, /Queued/)
	assertNoErrors()
	await until(
		'the new price',
		60,
		() => get(path),
		(page) => page.price() === 31,
	)
})

test('a save shows at once to the browser that made it', async () => {
	const key = freshKey('save')
	const path = `/products/${key}`
	assert.equal((await get(path)).price(), 10)
	await source('price', { handle: key, price: 31 })

	browser('open', `${APP}/edit`)
	await sleep(2000)
	browser('fill', 'input[name=token]', process.env.ADMIN_TOKEN!)
	browser('fill', 'input[name=handle]', key)
	browser('click', 'button[type=submit]')
	await waitFor('the new price', /Price: 31/)
	// Without the cookie it may still be the old one
	assert.ok([10, 31].includes((await get(path)).price()!))
	assert.match(browser('cookies'), /__Host-stet-fresh/)

	// The settle window of 40 s, and 15 s for what was cached in it
	for (let i = 0; /__Host-stet-fresh/.test(browser('cookies')); i++) {
		assert.ok(i < 35, 'the cookie was never cleared')
		await sleep(2000)
		browser('open', `${APP}${path}`)
	}
	await waitFor('the new price from the cache', /Price: 31/)
	assert.equal((await get(path)).price(), 31)
	assertNoErrors()
})
