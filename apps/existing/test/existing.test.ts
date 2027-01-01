import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { build, builtConfig, isPrerendered, ORIGIN, start, type App } from './harness.ts'

const LISTED = ['/', '/about', '/contact']
const FALLBACK = 'temporarily unavailable'

/** The navigation payload of a path. */
const rsc = (path: string) => `/RSC/R/${path === '/' ? '_root' : path.slice(1)}.txt`
const FORMATS = [
	{ format: 'HTML', url: (path: string) => path },
	{ format: 'RSC payload', url: rsc },
]

let built: ReturnType<typeof build>
before(() => {
	built = build()
	assert.equal(built.status, 0, built.output)
})

/** A Worker of its own for each claim: an empty cache, KV and purge budget. */
function running() {
	const app = {} as App
	before(async () => {
		Object.assign(app, await start())
	})
	after(() => app.stop?.())
	return app
}

/** A navigation payload is stored with its, here empty, query. */
const pages = <Entry extends { entrypoint: string; url: string }>(entries: Entry[]) =>
	entries
		.filter((entry) => entry.entrypoint === 'App')
		.map((entry) => ({ ...entry, url: entry.url.replace(/\?query=$/, '') }))

const pageUrls = (entries: { entrypoint: string; url: string }[]) =>
	[...new Set(pages(entries).map((entry) => entry.url))].sort()

const shown = (body: string) => Number(/text (\d+) of/.exec(body)?.[1])

// Titles name what of Waku they rely on, for the summary of `test:waku`
describe("1. only the listed public paths are stored, despite Waku's own `Cache-Control`", () => {
	const app = running()

	it('serves every path, and stores the listed ones only', async () => {
		for (const path of LISTED) {
			for (const { url } of FORMATS) {
				for (const expected of ['MISS', 'HIT']) {
					const page = await app.send(url(path))
					assert.equal(page.status, 200)
					assert.ok(page.body.includes(app.cms.text(path)), url(path))
					assert.equal(page.headers.get('cf-cache-status'), expected, url(path))
				}
			}
		}
		const signedIn = { cookie: 'session=ada' }
		const others: { path: string; expect: string; status?: number; headers?: object }[] = [
			{ path: '/unlisted', expect: app.cms.text('/unlisted') },
			{ path: rsc('/unlisted'), expect: app.cms.text('/unlisted') },
			{ path: '/dashboard', expect: 'Sign in first', status: 401 },
			{ path: rsc('/dashboard'), expect: 'Sign in first', status: 401 },
			{ path: '/dashboard', expect: 'Dashboard of ada', headers: signedIn },
			{ path: rsc('/dashboard'), expect: 'Dashboard of ada', headers: signedIn },
			{ path: '/api/status', expect: '"ok":true' },
			{ path: '/legal', expect: 'rendered at build time' },
			{ path: rsc('/legal'), expect: 'rendered at build time' },
			{ path: '/.well-known/health', expect: '"ok":true' },
		]
		assert.ok(isPrerendered('legal'))
		assert.ok(!isPrerendered('about'))
		for (const { path, expect, status = 200, headers = {} } of others) {
			for (let visit = 0; visit < 2; visit++) {
				const response = await app.send(path, { headers })
				assert.equal(response.status, status, path)
				assert.ok(response.body.includes(expect), `${path}: ${response.body.slice(0, 200)}`)
			}
		}
		assert.deepEqual(
			pageUrls((await app.state()).ever),
			LISTED.flatMap((path) => FORMATS.map(({ url }) => ORIGIN + url(path))).sort(),
		)
	})
})

describe('2. signed-in and draft requests reach the app as sent', () => {
	const app = running()
	const visitors = [
		{ who: 'signed in', cookie: 'theme=dark; session=ada', renews: true },
		{ who: 'draft', cookie: 'draft=1; theme=dark', renews: false },
	]

	for (const { format, url } of FORMATS) {
		it(`${format}: live, with the cookies and nothing stored`, async () => {
			// One page is cached for the public already, one is not
			const warm = await app.send(url('/about'))
			// What the data cache has, which an earlier test may have filled
			const before = `text ${shown(warm.body)} of /about`
			assert.ok(warm.body.includes(before))
			const kept = (await app.state()).ever.length
			app.cms.versions.set('/about', (app.cms.versions.get('/about') ?? 1) + 1)

			for (const path of ['/about', '/contact']) {
				for (const { who, cookie, renews } of visitors) {
					for (const method of ['GET', 'HEAD', 'POST']) {
						const target = `${url(path)}?utm=${method}`
						const headers = { cookie, authorization: 'Bearer abc' }
						const body = method === 'POST' ? 'sent=1' : ''
						const response = await app.send(target, { method, headers, ...(body && { body }) })
						const label = `${who} ${method} ${target}`
						const seen = JSON.parse(response.headers.get('x-seen') ?? 'null')
						assert.ok(seen, `${label} did not reach the app`)
						assert.equal(seen.method, method, label)
						assert.equal(seen.url, ORIGIN + target, label)
						assert.equal(seen.body, body, label)
						for (const [name, value] of Object.entries({ ...headers, accept: 'text/html' })) {
							assert.equal(seen.headers[name], value, `${label}: ${name}`)
						}
						assert.doesNotMatch(response.headers.get('cache-control') ?? '', /public/, label)
						assert.equal(
							response.headers.get('set-cookie')?.startsWith('session=ada;') ?? false,
							renews,
							label,
						)
						if (method === 'GET') {
							const fresh = who === 'draft' ? `draft of ${path}` : app.cms.text(path)
							assert.ok(response.body.includes(fresh), `${label} is not fresh`)
						}
					}
				}
			}

			assert.equal((await app.state()).ever.length, kept, 'something of theirs was stored')
			const copies = (await app.fallbackCopies()).join()
			assert.doesNotMatch(copies, /draft of/)
			assert.ok(!copies.includes(app.cms.text('/about')), 'their read was kept')
			const publicly = await app.send(url('/about'))
			assert.equal(publicly.headers.get('cf-cache-status'), 'HIT')
			assert.equal(publicly.headers.get('set-cookie'), null)
			assert.ok(publicly.body.includes(before))
		})
	}

	it('renews the session on the dashboard, which is not stored', async () => {
		for (const { url } of FORMATS) {
			const response = await app.send(url('/dashboard'), { headers: { cookie: 'session=ada' } })
			assert.ok(response.body.includes('Dashboard of ada'))
			assert.match(response.headers.get('set-cookie')!, /^session=ada;/)
		}
		assert.ok((await app.state()).ever.every((entry) => !entry.url.includes('dashboard')))
	})

	it('answers a listed media type from the app, without storing it', async () => {
		const kept = (await app.state()).ever.length
		const response = await app.send('/about', { headers: { accept: 'text/markdown' } })
		assert.match(response.headers.get('content-type')!, /^text\/markdown/)
		assert.equal(response.body, '# /about\n')
		assert.equal((await app.state()).ever.length, kept)
	})
})

describe('a personal part of a cached page, as a lazy slice', () => {
	const app = running()

	it('gives two visitors their own, and stores neither', async () => {
		for (const name of ['Grace', 'Alan']) {
			const headers = { cookie: `name=${name}` }
			for (const { url } of FORMATS) {
				for (let visit = 0; visit < 2; visit++) {
					const page = await app.send(url('/greeting'), { headers })
					assert.doesNotMatch(page.body, /Hello/)
				}
			}
			const slice = await app.send('/RSC/S/hello.txt', { headers })
			assert.ok(slice.body.includes(`Hello ${name}`), slice.body)
			assert.equal(slice.headers.get('cache-control'), 'private, no-store')
		}
		const { ever } = await app.state()
		assert.deepEqual(pageUrls(ever), FORMATS.map(({ url }) => ORIGIN + url('/greeting')).sort())
		assert.ok(ever.every((entry) => !/Grace|Alan/.test(entry.body)))
	})
})

describe('3. fallback content is not stored as a good page', () => {
	const app = running()
	const failures = [
		{ failure: 'fails', path: '/about', set: () => (app.cms.down = true) },
		{ failure: 'is too slow', path: '/contact', set: () => (app.cms.delayMs = 3000) },
	]
	const recover = () => Object.assign(app.cms, { down: false, delayMs: 0 })

	for (const { format, url } of FORMATS) {
		for (const { failure, path, set } of failures) {
			it(`${format}: shows it, but does not store it, when the CMS ${failure}`, async () => {
				set()
				for (let visit = 0; visit < 2; visit++) {
					const page = await app.send(url(path))
					assert.equal(page.status, 200)
					assert.ok(page.body.includes(FALLBACK))
					assert.equal(page.headers.get('cache-control'), 'private, no-store')
				}
				assert.ok(!pageUrls((await app.state()).stored).includes(ORIGIN + url(path)))
				recover()
				const page = await app.send(url(path))
				assert.ok(page.body.includes(app.cms.text(path)))
				assert.equal(page.headers.get('cf-cache-status'), 'MISS')
				// For the next format
				await app.forgetData()
			})
		}

		it(`${format}: keeps the good page when a refresh only has the fallback`, async () => {
			recover()
			const good = app.cms.text('/')
			assert.ok((await app.send(url('/'))).body.includes(good))
			await app.forgetData()
			app.cms.down = true

			// Within stale-while-revalidate, then past it
			for (const [seconds, expected] of [
				[400, 'UPDATING'],
				[1000, 'STALE'],
			] as const) {
				await app.age('App', seconds)
				const during = await app.send(url('/'))
				assert.equal(during.headers.get('cf-cache-status'), expected)
				assert.ok(during.body.includes(good), expected)
				await app.idle()
				const { stored } = await app.state()
				const page = pages(stored).find((entry) => entry.url === ORIGIN + url('/'))
				assert.ok(page?.body.includes(good), `the good page is gone after ${expected}`)
				assert.ok(!page!.body.includes(FALLBACK))
			}
			recover()
		})
	}
})

/**
 * Visits the pages until `until` says so, and tells for each how long each
 * version took to show, from when it was published.
 */
async function watch(
	app: App,
	urls: string[],
	published: Map<number, number>,
	until: (versions: number[]) => boolean,
) {
	const delays = urls.map(() => new Map<number, number>())
	const deadline = Date.now() + 90_000
	for (;;) {
		const versions = await Promise.all(
			urls.map(async (url, i) => {
				const version = shown((await app.send(url)).body)
				for (const [change, at] of published) {
					if (change <= version && !delays[i]!.has(change)) {
						delays[i]!.set(change, Date.now() - at)
					}
				}
				return version
			}),
		)
		if (until(versions)) {
			return delays
		}
		assert.ok(Date.now() < deadline, `still showing ${versions}`)
		await sleep(200)
	}
}

/** Publishes `/about` every few seconds, noting when. */
async function publishEvery(app: App, ms: number, times: number, published: Map<number, number>) {
	for (let i = 0; i < times; i++) {
		if (i) {
			await sleep(ms)
		}
		const at = Date.now()
		await app.publish('/about')
		published.set(app.cms.versions.get('/about')!, at)
	}
}

describe('4. a publish shows quickly', () => {
	const app = running()
	const urls = FORMATS.map(({ url }) => url('/about'))

	before(async () => {
		for (const url of urls) {
			await app.send(url)
			assert.equal((await app.send(url)).headers.get('cf-cache-status'), 'HIT')
		}
	})

	it('a single one within about 3 s', async (t) => {
		const published = new Map<number, number>()
		await publishEvery(app, 0, 1, published)
		const delays = await watch(app, urls, published, (versions) => versions.every((v) => v === 2))
		for (const [i, { format }] of FORMATS.entries()) {
			const ms = delays[i]!.get(2)!
			t.diagnostic(`${format}: shown after ${ms} ms`)
			assert.ok(ms < 6000, `${format} took ${ms} ms`)
		}
	})

	it('each of a steady stream within about 12 s', async (t) => {
		// Past the gap after the publish before
		await sleep(10_000)
		const published = new Map<number, number>()
		let done = false
		const publishing = publishEvery(app, 3000, 12, published).finally(() => (done = true))
		const [delays] = await Promise.all([
			watch(app, urls, published, (versions) => done && versions.every((v) => v === 14)),
			publishing,
		])
		for (const [i, { format }] of FORMATS.entries()) {
			const all = [...delays[i]!.values()]
			assert.equal(all.length, 12)
			t.diagnostic(`${format}: shown after ${all.join(', ')} ms`)
			assert.ok(Math.max(...all) < 15_000, `${format} took ${Math.max(...all)} ms`)
		}
	})
})

describe('5. a burst of publishes shares its purge calls', () => {
	const app = running()

	it('ten publishes 3 s apart take clearly fewer than 20', async (t) => {
		const urls = LISTED.flatMap((path) => FORMATS.map(({ url }) => url(path)))
		for (const url of urls) {
			await app.send(url)
		}
		const published = new Map<number, number>()
		let done = false
		const publishing = publishEvery(app, 3000, 10, published).finally(() => (done = true))
		// `/about` comes second in `urls`, after both of `/`
		await Promise.all([
			watch(app, urls, published, (versions) => done && versions[2] === 11 && versions[3] === 11),
			publishing,
		])
		// What is still queued goes out within one gap
		await sleep(12_000)
		const { calls } = await app.state()
		const total = calls.invalidate + calls.purge
		t.diagnostic(`${total} calls: ${calls.invalidate} invalidate, ${calls.purge} purge`)
		assert.ok(total >= 4, `only ${total}: did the publishes arrive?`)
		// Without sharing, the purge budget alone keeps it to 12
		assert.ok(total <= 10, `${total} calls`)
	})
})

describe('a browser revalidation', () => {
	const app = running()

	for (const { format, url } of FORMATS) {
		it(`${format}: is a 304 from the cache, without a body`, async () => {
			const first = await app.send(url('/about'))
			const etag = first.headers.get('etag')!
			assert.match(etag, /^W\//)
			const again = await app.send(url('/about'), { headers: { 'if-none-match': etag } })
			assert.deepEqual([again.status, again.body], [304, ''])
			assert.equal(again.headers.get('etag'), etag)
			assert.equal(again.headers.get('cf-cache-status'), 'HIT')
		})
	}

	it('gets the payload with a type that Cloudflare compresses', async () => {
		const payload = await app.send(rsc('/about'))
		assert.equal(payload.headers.get('content-type'), 'text/x-component')
	})
})

describe('6. the app builds without a login', () => {
	it('with the AI binding, no Cloudflare variables and an empty home', () => {
		assert.deepEqual(
			Object.keys(built.env).filter((name) => name.startsWith('CLOUDFLARE_')),
			[],
		)
		assert.equal(built.status, 0, built.output)
		assert.deepEqual(builtConfig().ai, { binding: 'AI' })
	})
})

describe("7. Waku's `INTENT`: a navigation to a missing or moved page is not stored as good", () => {
	const app = running()

	before(() => {
		app.cms.gone.add('/contact')
		app.cms.moved.set('/about', '/')
	})

	const visit = async (path: string) => {
		const { status, headers } = await app.send(rsc(path))
		// What Waku answers, whatever the page did
		assert.equal(status, 200, path)
		return headers.get('cf-cache-status')
	}

	it('keeps a missing one as briefly as a 404, and a redirect not at all', async () => {
		assert.equal((await app.send('/contact')).status, 404)
		assert.equal((await app.send('/about', { redirect: 'manual' })).status, 307)

		assert.equal(await visit('/'), 'MISS')
		assert.equal(await visit('/contact'), 'MISS')
		assert.equal(await visit('/about'), 'BYPASS')
		assert.equal(await visit('/about'), 'BYPASS')

		// Past the minute of a 404, well within the lifetime of the page
		await app.age('App', 100)
		assert.equal(await visit('/'), 'HIT')
		assert.notEqual(await visit('/contact'), 'HIT')
		assert.ok((await app.state()).ever.every((entry) => !entry.url.includes('about.txt')))
	})
})

describe('8. an answer the app says is private is not stored', () => {
	const app = running()

	const twice = async (url: string) => [await app.send(url), await app.send(url)] as const
	const storedAt = async (url: string) => pageUrls((await app.state()).ever).includes(ORIGIN + url)

	it('of middleware that answers a covered path itself', async () => {
		const [first, second] = await twice('/token')
		assert.notEqual(first.body, second.body)
		assert.equal(second.headers.get('cache-control'), 'private, no-store')
		assert.ok(!(await storedAt('/token')))
	})

	it('unlike one without the header', async () => {
		const [first, second] = await twice('/stamp')
		assert.equal(first.body, second.body)
		assert.equal(second.headers.get('cf-cache-status'), 'HIT')
	})

	for (const [when, path] of [
		['before', '/offers'],
		['after', '/members'],
	] as const) {
		for (const { format, url } of FORMATS) {
			it(`${format}: of a page, said by middleware ${when} it renders`, async () => {
				for (const response of await twice(url(path))) {
					assert.equal(response.status, 200)
					assert.ok(response.body.includes(app.cms.text(path)))
					assert.equal(response.headers.get('cf-cache-status'), 'BYPASS')
					assert.equal(response.headers.get('cache-control'), 'private, no-store')
				}
				assert.ok(!(await storedAt(url(path))))
			})
		}
	}

	it('while pages and missing pages, which Waku calls private itself, are', async () => {
		app.cms.gone.add('/contact')
		for (const [path, status] of [
			['/about', 200],
			['/contact', 404],
		] as const) {
			for (const { format, url } of FORMATS) {
				const [first, second] = await twice(url(path))
				const label = `${format} of ${path}`
				assert.equal(first.headers.get('cf-cache-status'), 'MISS', label)
				assert.equal(second.headers.get('cf-cache-status'), 'HIT', label)
				// A navigation says it in the payload
				assert.equal(second.status, format === 'HTML' ? status : 200, label)
			}
		}
	})
})

describe("9. Waku's render error log line: a page with a render error is not stored", () => {
	const app = running()
	const storedBody = async (url: string) =>
		pages((await app.state()).stored).find((entry) => entry.url === ORIGIN + url)?.body

	for (const { format, url } of FORMATS) {
		it(`${format}: of a component that throws`, async () => {
			const path = url('/about')
			app.cms.broken.add('/about')
			for (let visit = 0; visit < 2; visit++) {
				const page = await app.send(path)
				assert.equal(page.status, 200)
				assert.ok(page.body.includes(app.cms.text('/about')))
				assert.equal(page.headers.get('cf-cache-status'), 'BYPASS')
				assert.equal(page.headers.get('cache-control'), 'private, no-store')
			}
			app.cms.broken.clear()
			await app.forgetData()
			assert.equal((await app.send(path)).headers.get('cf-cache-status'), 'MISS')
			const good = await storedBody(path)
			assert.ok(good)

			// A refresh with a render error keeps what was there
			app.cms.broken.add('/about')
			await app.forgetData()
			await app.age('App', 400)
			const { asked } = app.cms
			await app.send(path)
			await app.idle()
			assert.ok(app.cms.asked > asked, 'it was not rendered again')
			assert.equal(await storedBody(path), good)
			app.cms.broken.clear()
			await app.forgetData()
		})
	}
})

describe("10. Waku's `query`: a page gets the search params its policy lists", () => {
	const app = running()

	it('as HTML and as a navigation payload, each stored of its own', async () => {
		for (const sort of ['price', 'name']) {
			const search = `sort=${sort}`
			for (const path of [
				`/about?${search}`,
				`${rsc('/about')}?query=${encodeURIComponent(search)}`,
			]) {
				for (const expected of ['MISS', 'HIT']) {
					const page = await app.send(path)
					assert.equal(page.headers.get('cf-cache-status'), expected, path)
					assert.ok(page.body.includes(`sorted by ${sort}`), path)
				}
			}
		}
	})
})

describe("11. Waku's route precedence: a policy covers only what its page renders", () => {
	const app = running()

	it('of overlapping routes', async () => {
		const routes = {
			'/shelf/lamp': 'One item of the shelf',
			'/shelf/sale': 'The sale shelf',
			'/shelf/box-large': 'A box of the shelf',
			'/shelf/lamp/shade': 'Deeper in the shelf',
		}
		for (const [path, text] of Object.entries(routes)) {
			for (const { url } of FORMATS) {
				for (let visit = 0; visit < 2; visit++) {
					const page = await app.send(url(path))
					assert.ok(page.body.includes(text), url(path))
				}
			}
		}
		assert.deepEqual(
			pageUrls((await app.state()).ever),
			FORMATS.map(({ url }) => ORIGIN + url('/shelf/lamp')).sort(),
		)
	})
})

describe('12. Waku awaits a server function before it answers: `updateTags` sets its cookie', () => {
	const app = running()
	const text = 'text 2 of /about'
	let actionFile: string
	let cookie: string
	let etag: string

	/** The `Cookie` a browser would send after this answer. */
	const cookieOf = (response: { headers: { get(name: string): string | null } }) =>
		/__Host-stet-fresh-\w+=[^;]+/.exec(response.headers.get('set-cookie') ?? '')?.[0] ?? ''

	const call = (name: string, body: string, location?: string) =>
		app.send(`/RSC/F/${actionFile}/${name}.txt`, {
			method: 'POST',
			headers: {
				accept: '*/*',
				'content-type': 'text/plain;charset=UTF-8',
				...(location && { 'X-Waku-Action-Location': location }),
			},
			body,
		})

	/** A multipart body, as a form and `encodeReply` send one. */
	const post = (path: string, fields: [string, string][]) =>
		app.send(path, {
			method: 'POST',
			redirect: 'manual',
			headers: { accept: '*/*', 'content-type': 'multipart/form-data; boundary=stet' },
			body: `${fields
				.map(
					([name, value]) =>
						`--stet\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
				)
				.join('')}--stet--\r\n`,
		})

	const assertPrivate = (response: Awaited<ReturnType<App['send']>>, label: string) => {
		assert.equal(response.headers.get('cache-control'), 'private, no-store', label)
		for (const name of ['etag', 'cache-tag', 'cloudflare-cdn-cache-control', 'cf-cache-status']) {
			assert.equal(response.headers.get(name), null, `${label}: ${name}`)
		}
	}

	before(async () => {
		const editor = await app.send('/editor')
		actionFile = /\$ACTION_ID_(\w+)#saveAndShow/.exec(editor.body)![1]!
		app.cms.gone.add('/contact')
		await app.send('/about')
		etag = (await app.send(rsc('/about'))).headers.get('etag')!
		assert.equal((await app.send('/contact')).status, 404)
		app.cms.versions.set('/about', 2)
		app.cms.gone.delete('/contact')
	})

	it('a server action that refreshes answers with the new data and the cookie', async () => {
		const saved = await call('save', '["/about"]', '/about')
		assert.equal(saved.status, 200)
		assert.ok(saved.body.includes(text), saved.body)
		assert.match(
			saved.headers.get('set-cookie')!,
			/^__Host-stet-fresh-\w+=[\w.-]+; Max-Age=900; Path=\/; HttpOnly; Secure; SameSite=Lax$/,
		)
		assert.match(saved.headers.get('cache-control')!, /^private/)
		cookie = cookieOf(saved)
	})

	it('renders the page live for that visitor, while others get the cached one', async () => {
		for (const path of ['/about', rsc('/about')]) {
			const own = await app.send(path, { headers: { cookie, 'if-none-match': etag } })
			assert.equal(own.status, 200, path)
			assert.ok(own.body.includes(text), path)
			assertPrivate(own, path)
			assert.equal(own.headers.get('set-cookie'), null, path)

			const other = await app.send(path)
			assert.ok(other.body.includes('text 1 of /about'), path)
			assert.equal(other.headers.get('cf-cache-status'), 'HIT', path)
		}
		const unchanged = await app.send(rsc('/about'), { headers: { 'if-none-match': etag } })
		assert.equal(unchanged.status, 304)
		assertPrivate(await app.send('/about', { method: 'HEAD', headers: { cookie } }), 'HEAD')
		assert.ok((await app.state()).ever.every((entry) => !entry.body.includes(text)))
	})

	it('a form without JavaScript redirects, and its target shows the new data', async () => {
		const saved = await post('/editor', [
			[`$ACTION_ID_${actionFile}#saveAndShow`, ''],
			['path', '/contact'],
		])
		assert.equal(saved.status, 303, saved.body)
		assert.equal(saved.headers.get('location'), '/about')
		const own = cookieOf(saved)
		// A page that was cached as missing
		const created = await app.send('/contact', { headers: { cookie: own } })
		assert.equal(created.status, 200)
		assert.ok(created.body.includes(app.cms.text('/contact')))
		assertPrivate(created, 'created')
		const others = await app.send('/contact')
		assert.equal(others.status, 404)
		assert.equal(others.headers.get('cf-cache-status'), 'HIT')
	})

	it('a server action that redirects sets the cookie on its payload', async () => {
		const saved = await post(`/RSC/F/${actionFile}/saveAndShow.txt`, [
			['_1_path', '/about'],
			['0', '["$K1"]'],
		])
		assert.equal(saved.status, 200, saved.body)
		assert.ok(saved.body.includes('\\"location\\":\\"/about\\"'), saved.body)
		const own = cookieOf(saved)
		const target = await app.send(rsc('/about'), { headers: { cookie: own } })
		assert.ok(target.body.includes(text))
		assertPrivate(target, 'target')
	})

	it('an API route adds its tags to those of the cookie', async () => {
		const saved = await app.send('/api/save', {
			method: 'POST',
			headers: { 'content-type': 'application/json', cookie },
			body: JSON.stringify({ paths: ['/'] }),
		})
		assert.equal(saved.status, 204, saved.body)
		cookie = cookieOf(saved)
		app.cms.versions.set('/', 2)
		for (const [path, expected] of [
			['/', 'text 2 of /'],
			['/about', text],
		]) {
			const refetched = await app.send(rsc(path!), { headers: { cookie } })
			assert.ok(refetched.body.includes(expected!), path)
		}
	})

	it('clears the cookie once purged and settled, and answers from the cache again', async () => {
		let own = await app.send('/about', { headers: { cookie } })
		for (let i = 0; i < 90 && !own.headers.get('set-cookie'); i++) {
			await sleep(1000)
			own = await app.send('/about', { headers: { cookie } })
		}
		assert.match(own.headers.get('set-cookie')!, /^__Host-stet-fresh-\w+=; Max-Age=0;/)
		assert.ok(own.headers.get('cf-cache-status'))
		assert.ok(own.body.includes(text))
		await app.idle()
		const after = await app.send(rsc('/about'), { headers: { 'if-none-match': etag } })
		assert.equal(after.status, 200)
		assert.ok(after.body.includes(text))
	})
})
