// In headless browsers, through agent-browser. Each session is its own visitor.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { after, test } from 'node:test'
import { APP, get, sleep } from './helpers.ts'

process.loadEnvFile(new URL('../.env.local', import.meta.url))
const STORE = process.env.NEXT_PUBLIC_SHOPIFY_STORE_DOMAIN!

const PAGES = [
	'/',
	'/collections',
	'/collections/north',
	'/products/blue-hour-summit',
	'/cart',
	'/nope',
]
const SIZES = { desktop: ['1280', '900'], mobile: ['390', '844'] } as const

const sessions = new Set<string>()

function browser(session: string) {
	sessions.add(session)
	const run = (...args: string[]) =>
		execFileSync('agent-browser', ['--session', session, ...args], { encoding: 'utf8' }).trim()
	const read = <T>(expression: string) =>
		JSON.parse(JSON.parse(run('eval', `JSON.stringify(${expression})`))) as T
	return {
		run,
		read,
		async open(path: string) {
			run('open', `${APP}${path}`)
			await sleep(3000)
		},
		async click(selector: string) {
			run('eval', `document.querySelector(${JSON.stringify(selector)}).click()`)
			await sleep(4000)
		},
		/** What went wrong on the page since the last time. */
		problems() {
			const found = [run('errors'), run('console')]
				.join('\n')
				.split('\n')
				.filter((line) => /error|warn|hydrat|uncaught/i.test(line))
			run('errors', '--clear')
			run('console', '--clear')
			return found
		},
	}
}

after(() => {
	for (const session of sessions) {
		execFileSync('agent-browser', ['--session', session, 'close'])
	}
})

test('an unknown page is a 404', async () => {
	for (const path of ['/nope', '/products/nope', '/collections/nope']) {
		assert.equal((await get(path)).status, 404, path)
	}
})

for (const [size, [width, height]] of Object.entries(SIZES)) {
	test(`every page hydrates without errors, ${size}`, async () => {
		const page = browser(`shop-${size}`)
		page.run('set', 'viewport', width, height)
		page.problems()
		for (const path of PAGES) {
			await page.open(path)
			assert.deepEqual(page.problems(), [], path)
		}
	})
}

test('client navigation, back and forward keep the document', async () => {
	const page = browser('shop-navigation')
	page.run('set', 'viewport', '1280', '900')
	await page.open('/')
	page.problems()
	page.run('eval', 'window.kept = true')
	const here = () => page.read<[string, boolean]>('[location.pathname, !!window.kept]')

	await page.click('main a[href="/collections"]')
	assert.deepEqual(await here(), ['/collections', true])
	await page.click('main a[href="/collections/north"]')
	assert.deepEqual(await here(), ['/collections/north', true])
	await page.click('main a[href^="/products/"]')
	const [product, kept] = await here()
	assert.ok(product.startsWith('/products/') && kept)

	// The variant is chosen through the URL, replacing the history entry
	await page.click('main a[href*="Size=Large"]')
	assert.ok(page.read<string>('location.search').includes('Size=Large'))
	assert.equal((await here())[1], true)

	for (const [move, path] of [
		['back', '/collections/north'],
		['back', '/collections'],
		['forward', '/collections/north'],
		['forward', product],
	]) {
		page.run('eval', `history.${move}()`)
		await sleep(3000)
		assert.deepEqual(await here(), [path, true], `${move} to ${path}`)
	}
	assert.deepEqual(page.problems(), [])
})

const lines = 'document.querySelectorAll("main [aria-label^=Remove]").length'
const totalQuantity =
	'Number(/Cart\\s+(\\d+)/.exec(document.querySelector("main").innerText)?.[1] ?? 0)'

async function addToCart(page: ReturnType<typeof browser>, handle: string) {
	await page.open(`/products/${handle}`)
	await page.click('button[name="add-to-cart"]')
}

test('the cart: add, change, remove, reload, and only for its own visitor', async () => {
	const first = browser('shop-first')
	const second = browser('shop-second')
	for (const page of [first, second]) {
		page.run('cookies', 'clear')
	}

	await addToCart(first, 'blue-hour-summit')
	await first.open('/cart')
	assert.equal(first.read<number>(totalQuantity), 1)

	await first.click('main [aria-label^=Increase]')
	assert.equal(first.read<number>(totalQuantity), 2)
	first.run('reload')
	await sleep(4000)
	assert.equal(first.read<number>(totalQuantity), 2, 'survives a reload')

	await second.open('/cart')
	assert.equal(second.read<number>(lines), 0, 'the second visitor starts empty')
	await addToCart(second, 'first-light')
	await second.open('/cart')
	await first.open('/cart')
	const titles = 'document.querySelector("main").innerText'
	assert.ok(first.read<string>(titles).includes('Blue Hour Summit'))
	assert.ok(!first.read<string>(titles).includes('First Light'))
	assert.ok(second.read<string>(titles).includes('First Light'))
	assert.ok(!second.read<string>(titles).includes('Blue Hour Summit'))

	// With the cart cookie, pages and payloads are what anyone gets
	const cookie = first.read<string>('document.cookie')
	const cartId = /(?:^|; )cart=([^;]+)/.exec(cookie)?.[1]
	assert.ok(cartId, 'a cart cookie')
	const secret = decodeURIComponent(cartId).split('/').pop()!.split('?')[0]!
	for (const path of ['/cart', '/', '/products/blue-hour-summit', '/RSC/R/cart.txt?query=']) {
		const answer = await get(path, { cookie })
		assert.equal(answer.status, 200, path)
		assert.ok(
			!answer.body.includes(secret) && !answer.body.includes('gid://shopify/CartLine'),
			path,
		)
	}
	const api = await get('/api/cart', { cookie })
	assert.equal(api.cacheControl, 'private, no-store')
	assert.ok(api.body.includes('Blue Hour Summit'))
	assert.ok(!(await get('/api/cart')).body.includes('Blue Hour Summit'))

	await first.click('main [aria-label^=Remove]')
	assert.equal(first.read<number>(lines), 0)
	first.run('reload')
	await sleep(4000)
	assert.equal(first.read<number>(lines), 0, 'stays removed')
	assert.deepEqual(first.problems(), [])
})

test('the cart: an unknown discount code, and where checkout goes', async () => {
	const page = browser('shop-checkout')
	page.run('cookies', 'clear')
	await addToCart(page, 'blue-hour-summit')
	await page.open('/cart')

	page.run('find', 'placeholder', 'Discount code', 'fill', 'NOPE-NOT-A-CODE')
	await sleep(1000)
	page.run(
		'eval',
		'[...document.querySelectorAll("main button")].find((b) => b.textContent.trim() === "Apply").click()',
	)
	await sleep(5000)
	const text = page.read<string>('document.querySelector("main").innerText')
	assert.match(text, /Enter a valid discount code/)
	assert.match(text, /NOPE-NOT-A-CODE\s+not applicable/i)

	// Aborted, so checkout is never opened
	page.run('network', 'route', `https://${STORE}/**`, '--abort')
	page.run('network', 'requests', '--clear')
	const checkout = (await (
		await fetch(`${APP}/api/cart`, {
			headers: { cookie: page.read<string>('document.cookie') },
		})
	).json()) as { cart: { checkoutUrl: string } }
	const expected = new URL(checkout.cart.checkoutUrl)
	assert.equal(expected.host, STORE)
	assert.match(expected.pathname, /^\/(cart\/c|checkouts)\//)

	page.run(
		'eval',
		'[...document.querySelectorAll("main button")].find((b) => b.textContent.includes("Checkout")).click()',
	)
	await sleep(5000)
	const requested = page.run('network', 'requests', '--filter', STORE)
	assert.ok(
		requested.includes(`https://${STORE}${expected.pathname}`),
		'the button goes to checkout',
	)
})
