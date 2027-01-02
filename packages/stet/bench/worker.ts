import { requestState } from '../src/context.ts'
import { getImageProps } from '../src/image.tsx'
import { Revalidator } from '../src/revalidator.ts'
import { pageRoutes, toPageRequest } from '../src/routes.ts'
import { deserialize, serialize, serializeArgs, sha256 } from '../src/serialize.ts'
import { staticElementId } from '../src/static-element.ts'
import { withFreshness } from '../src/update-tags.ts'

const tagsOf = (count: number, prefix = 'product') =>
	Array.from({ length: count }, (_, i) => `${prefix}:item-${i}`)

function routesOf(count: number) {
	const files = Array.from({ length: count - 1 }, (_, i) => `./pages/section-${i}/[slug].tsx`)
	files.push('./pages/products/[handle].tsx')
	const policies = { '/products/[handle]': { maxAge: 60, swr: 60, searchParams: ['page'] } }
	return pageRoutes(files, {}, policies as never)
}

const products = (count: number) =>
	Array.from({ length: count }, (_, i) => ({
		id: `gid://shop/Product/${i}`,
		title: `Product number ${i}`,
		description: 'A plain description of some length, as products have. '.repeat(3),
		price: { amount: i * 1.5, currency: 'EUR' },
		tags: ['new', 'sale', `tag-${i}`],
		image: { url: `https://cdn.example.com/${i}.jpg`, width: 800, height: 600 },
		available: i % 3 === 0,
	}))

const pageRequest = () =>
	new Request('https://example.com/products/shoe?page=2&utm_source=mail', {
		headers: { Accept: 'text/html', Cookie: 'session=abc; theme=dark' },
	})
const [few, many] = [routesOf(10), routesOf(1000)]
const list = products(100)
const listText = serialize(list, 'list')
const html = new TextEncoder().encode('<p>page</p>'.repeat(10_000)).buffer

/** One call each, without I/O. Made in a handler, as a `Request` can't exist before. */
function makeCases(): Record<string, () => unknown> {
	const page = pageRequest()
	const answer = new Response('ok')
	return {
		'request: 10 routes': () => toPageRequest(page, few),
		'request: 1000 routes': () => toPageRequest(page, many),
		'request: withFreshness': () => withFreshness(page, async () => answer),
		'read: static element probe': () => requestState.run({} as never, staticElementId),
		'read: arguments, string': () => serializeArgs('shoe', 'product'),
		'read: arguments, object': () =>
			serializeArgs({ handle: 'shoe', page: 2, filters: ['red', 'xl'] }, 'product'),
		'read: parse 100 products': () => deserialize(listText),
		'load: serialize 100 products': () => serialize(list, 'list'),
		'load: hash of arguments': () => sha256('["shoe"]'),
		'load: hash of a 110 KB page': () => sha256(html),
		'render: image props': () =>
			getImageProps({ src: 'https://cdn.example.com/a.jpg', alt: '', sizes: '50vw', fill: true }),
	}
}

/** The real object, on its real storage. */
export class Bench extends Revalidator {
	// No flush in between: only what the calls themselves cost
	override async alarm() {}

	removals(count: number) {
		this.mark(tagsOf(count, 'removed'))
	}

	ask(tags: number, calls: number) {
		const asked = tagsOf(tags)
		for (let i = 0; i < calls; i++) {
			this.changes(asked)
		}
	}

	/** Webhooks in a row, each with a tag of its own. */
	async burst(calls: number) {
		for (let i = 0; i < calls; i++) {
			await this.enqueue([`burst:${i}`])
		}
	}
}

type Env = { BENCH: DurableObjectNamespace<Bench> }

export default {
	async fetch(request: Request, env: Env) {
		const [method, ...args] = (await request.json()) as [string, ...(string | number)[]]
		const cases = makeCases()
		if (method === 'names') {
			return Response.json(Object.keys(cases))
		}
		if (method === 'case') {
			const run = cases[args[0]!]!
			for (let i = 0; i < Number(args[1]); i++) {
				await run()
			}
			return new Response()
		}
		const [name, ...rest] = args
		const object = env.BENCH.getByName(String(name)) as never as Record<
			string,
			(...args: unknown[]) => Promise<void>
		>
		await object[method]!(...rest)
		return new Response()
	},
}
