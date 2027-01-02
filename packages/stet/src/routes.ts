import type { CreatePagesConfig } from 'waku/router'
import { checkSeconds } from './check-number.ts'

/** How long a dynamic page is cached, and what its cache is keyed on. */
export type PagePolicy = {
	/** Seconds the edge serves the page as fresh. */
	maxAge: number
	/** Seconds after that in which it is served stale while re-rendering. */
	swr: number
	/** Seconds it is served when re-rendering fails. @default 86400, a day */
	staleIfError?: number
	/** Search params the page reads. All others are dropped before rendering. */
	searchParams?: string[]
	/**
	 * Search params with unbounded values: a request with one is rendered without
	 * the cache, with its whole query.
	 */
	uncachedParams?: (name: string, value: string) => boolean
	/**
	 * Which paths of the route the policy covers. It gets the decoded path, such
	 * as `/a b`. Any other path is answered without the cache, with the request
	 * as it came. Only in `pages`.
	 */
	match?: (path: string) => boolean
}

/** The keys a `pageCache` export can hold: it is read without running the page. */
export const PAGE_CACHE_KEYS = ['maxAge', 'swr', 'staleIfError', 'searchParams'] as const

/** For `export const pageCache = { … } satisfies PageCache` in a dynamic page. */
export type PageCache = Pick<PagePolicy, (typeof PAGE_CACHE_KEYS)[number]>

/** The dynamic pages of Waku's generated types. Any path before those exist. */
type DynamicPath = CreatePagesConfig extends { pages: infer Page }
	? Exclude<Page, { render: 'static' }> extends infer Dynamic
		? Dynamic extends { path: infer Path extends string }
			? Path
			: never
		: never
	: `/${string}`

/** Cache policies by path: `pages` of `defineStet` and `createWorker`. */
export type PagePolicies = Partial<Record<DynamicPath, PagePolicy>>

type Segment =
	| { type: 'literal'; name: string }
	| { type: 'param'; prefix: string; suffix: string }
	| { type: 'catchAll' }

export type PageRoute = {
	path: string
	spec: Segment[]
	/** Where the catch-all is in `spec`, or -1. */
	catchAll: number
	policy?: PagePolicy
}

// The rules below mirror Waku's fsRouter and createPages
const IGNORED_FOLDERS = ['_actions', '_components', '_hooks']
const SLUG = /^(.*?)\[([^\]]+)\](.*)$/

const encodePath = (text: string) =>
	text.replace(/[\p{Cc} "#%<>?`{}]|\P{ASCII}+/gu, encodeURIComponent)

const withoutGroups = (parts: string[]) =>
	`/${parts.filter((part) => !part.startsWith('(')).join('/')}`

export type FileKind = 'page' | 'api' | 'layout' | 'root' | 'slice' | 'interceptor' | 'ignored'

/** What fsRouter makes of a file under `pages/`, and the path it answers. */
export function readRouteFile(file: string): { kind: FileKind; path: string } {
	const parts = file
		.replace(/^(?:\.\/|\/)?(?:src\/)?pages\//, '')
		.replace(/\.\w+$/, '')
		.split('/')
	const [first] = parts
	const last = parts.at(-1)!
	const path = withoutGroups(last === 'index' ? parts.slice(0, -1) : parts)
	if (parts.some((part) => IGNORED_FOLDERS.includes(part))) {
		return { kind: 'ignored', path }
	}
	if (first === '_slices') {
		return { kind: 'slice', path }
	}
	if (first === '_interceptors') {
		return { kind: 'interceptor', path }
	}
	if (first === '_api') {
		return { kind: 'api', path: `/${parts.slice(1).join('/')}` }
	}
	if (last === '_layout') {
		return { kind: 'layout', path }
	}
	if (last === '_root') {
		return { kind: 'root', path }
	}
	return { kind: 'page', path }
}

function toSpec(path: string): Segment[] {
	return path
		.split('/')
		.filter(Boolean)
		.map((name) => {
			const param = SLUG.exec(name)
			if (!param) {
				return { type: 'literal', name: encodePath(name) }
			}
			return param[2]!.startsWith('...')
				? { type: 'catchAll' }
				: { type: 'param', prefix: encodePath(param[1]!), suffix: encodePath(param[3]!) }
		})
}

const specificity = (segment: Segment) =>
	segment.type === 'literal'
		? Infinity
		: segment.type === 'param'
			? segment.prefix.length + segment.suffix.length
			: 0

const isCatchAll = (spec: Segment[]) => spec.at(-1)?.type === 'catchAll'

function byPriority({ spec: a }: PageRoute, { spec: b }: PageRoute) {
	if (a.length === 0 && isCatchAll(b)) {
		return -1
	}
	if (b.length === 0 && isCatchAll(a)) {
		return 1
	}
	if (a.length !== b.length) {
		return b.length - a.length
	}
	for (let i = 0; i < a.length; i++) {
		const [x, y] = [specificity(a[i]!), specificity(b[i]!)]
		if (x !== y) {
			return x > y ? -1 : 1
		}
	}
	return Number(isCatchAll(a)) - Number(isCatchAll(b))
}

const listedEntries = (listed: PagePolicies) =>
	(Object.entries(listed) as [string, PagePolicy][]).map(
		([path, policy]) => [withoutGroups(path.split('/').filter(Boolean)), policy] as const,
	)

/** As `pageCache` exports are checked while building. */
function checkPolicies(listed: PagePolicies) {
	for (const [path, policy] of Object.entries(listed) as [string, PagePolicy | undefined][]) {
		// Left out on purpose, such as outside production
		if (!policy) {
			continue
		}
		const { maxAge, swr, staleIfError } = policy
		checkSeconds(`\`pages['${path}'].maxAge\``, maxAge)
		checkSeconds(`\`pages['${path}'].swr\``, swr)
		if (staleIfError !== undefined) {
			checkSeconds(`\`pages['${path}'].staleIfError\``, staleIfError)
		}
	}
}

/**
 * Every route of the app, most specific first, so that an uncached route is
 * never taken for a cached one with a param in the same place.
 *
 * @param files The page files, as `./pages/….tsx`.
 * @param declared The `pageCache` of each file that exports one.
 * @param listed The `pages` of `createWorker`.
 */
export function pageRoutes(
	files: string[],
	declared: Record<string, PagePolicy>,
	listed: PagePolicies = {},
): PageRoute[] {
	const routes = files.flatMap((file) => {
		const { kind, path } = readRouteFile(file)
		return kind === 'page' || kind === 'api' ? { file, path, api: kind === 'api' } : []
	})
	checkPolicies(listed)
	const policies = new Map(listedEntries(listed))
	const paths = new Set(routes.flatMap(({ api, path }) => (api ? [] : path)))
	for (const path of policies.keys()) {
		if (!paths.has(path)) {
			throw new Error(`createWorker: there is no page at ${path}`)
		}
	}
	for (const { file, path, api } of routes) {
		const policy = declared[file]
		// `pages` wins as a whole: see `overlapWarnings`
		if (!api && policy && !policies.has(path)) {
			policies.set(path, policy)
		}
	}
	return routes
		// Waku gives a page precedence over an API route of the same shape
		.sort((a, b) => Number(a.api) - Number(b.api))
		.map(({ path, api }) => {
			const spec = toSpec(path)
			return {
				path,
				spec,
				catchAll: spec.findIndex((segment) => segment.type === 'catchAll'),
				policy: api ? undefined : policies.get(path),
			}
		})
		.sort(byPriority)
}

/** One warning for each route that has a policy both ways. */
export function overlapWarnings(
	srcDir: string,
	declared: Record<string, PagePolicy>,
	listed: PagePolicies = {},
) {
	const inList = new Set(listedEntries(listed).map(([path]) => path))
	const overlaps = new Map(
		Object.keys(declared).flatMap((file) => {
			const { path } = readRouteFile(file)
			return inList.has(path) ? [[path, `${srcDir}/${file.slice(2)}`] as const] : []
		}),
	)
	return [...overlaps].map(
		([path, file]) =>
			`[stet] ${path} has a cache policy in two places: \`pageCache\` in ${file} and \`pages\` of createWorker. The one in \`pages\` is used. Remove one of them.`,
	)
}

/** Whether nothing in the path is fixed. */
function matchesAnything({ spec, catchAll }: PageRoute) {
	const isOpen = (segment: Segment) =>
		segment.type === 'param' && !segment.prefix && !segment.suffix
	return catchAll !== -1 && spec.slice(0, catchAll).every(isOpen)
}

/** One warning for each catch-all that matches anything and whose policy has no `match`. */
export function catchAllWarnings(srcDir: string, routes: PageRoute[]) {
	const paths = routes.flatMap((route) =>
		matchesAnything(route) && route.policy && !route.policy.match ? [route.path] : [],
	)
	return [...new Set(paths)].map(
		(path) =>
			`[stet] ${path} has a cache policy for every path without a page of its own: what middleware answers is cached too, without cookies. Say which paths it covers with \`match\` in \`pages\` of ${srcDir}/stet.ts.`,
	)
}

function matchSegment(spec: Segment, segment: string) {
	if (spec.type === 'literal') {
		return spec.name === segment
	}
	if (spec.type === 'catchAll') {
		return true
	}
	if (!segment.startsWith(spec.prefix) || !segment.endsWith(spec.suffix)) {
		return false
	}
	const value = segment.slice(spec.prefix.length, segment.length - spec.suffix.length)
	if (!value.includes('%')) {
		return value !== ''
	}
	try {
		return !!decodeURIComponent(value)
	} catch {
		return false
	}
}

/** Runs for each route on every request, so without closures or new arrays. */
function matches({ spec, catchAll }: PageRoute, parts: string[]) {
	const extra = parts.length - spec.length
	// A catch-all at the end needs at least one segment, except at the root
	const needsOne = catchAll > 0 && catchAll === spec.length - 1
	if (catchAll === -1 ? extra !== 0 : extra < (needsOne ? 0 : -1)) {
		return false
	}
	for (let i = 0; i < spec.length; i++) {
		const part = catchAll !== -1 && i > catchAll ? i + extra : i
		if (i !== catchAll && !matchSegment(spec[i]!, parts[part]!)) {
			return false
		}
	}
	return true
}

// Escaped unreserved characters. No browser sends them, Waku reads another path,
// and each spelling would be a cache entry of its own
const NEEDLESS_ESCAPE = /%(?:2[de]|3\d|[46][1-9a-f]|[57][\da]|5f|7e)/i
const HIDDEN_SEPARATOR = /%2f|%5c/i
const WELL_KNOWN = /^\/\.well-known(?:\/|%2f|%5c|$)/i

function decode(path: string) {
	try {
		return decodeURIComponent(path)
	} catch {
		return null
	}
}

function covers({ spec, policy }: PageRoute, path: string) {
	if (WELL_KNOWN.test(path) && spec.some((segment) => segment.type === 'catchAll')) {
		return false
	}
	if (!policy?.match) {
		return true
	}
	const decoded = HIDDEN_SEPARATOR.test(path) ? null : decode(path)
	return decoded !== null && policy.match(decoded)
}

export function matchPage(routes: PageRoute[], path: string): PagePolicy | undefined {
	const parts = path === '/' ? [] : path.slice(1).split('/')
	if (parts.includes('') || NEEDLESS_ESCAPE.test(path)) {
		return
	}
	const route = routes.find((route) => matches(route, parts))
	return route && covers(route, path) ? route.policy : undefined
}

const DOT_SEGMENT = /(?:^|[/\\]|%2f|%5c)(?:\.|%2e){1,2}(?=$|[/\\]|%2f|%5c)/i

const isRoutePath = (path: string) =>
	path.startsWith('/') &&
	!(path.length > 1 && path.endsWith('/')) &&
	!path.endsWith('/index.html') &&
	!DOT_SEGMENT.test(path)

export function encodeRouteRscPath(path: string) {
	const rscPath =
		path === '/' ? 'R/_root' : path.startsWith('/_') ? `R/__${path.slice(2)}` : `R${path}`
	return `${rscPath}${rscPath.endsWith('_') ? '_' : ''}.txt`
}

/** The route path of a `/RSC/R/….txt` pathname, or `null` for anything else. */
export function parseRouteRscPathname(pathname: string): string | null {
	if (!pathname.startsWith('/RSC/R/') || !pathname.endsWith('.txt')) {
		return null
	}
	const encoded = pathname.slice('/RSC/'.length)
	let rscPath = encoded.slice(0, -'.txt'.length)
	if (rscPath.endsWith('_')) {
		rscPath = rscPath.slice(0, -1)
	}
	const rest = rscPath.slice(1)
	const path = rest === '/_root' ? '/' : rest.startsWith('/__') ? `/_${rest.slice(3)}` : rest
	return isRoutePath(path) && encodeRouteRscPath(path) === encoded ? path : null
}

function filterSearch(search: URLSearchParams, allowed: string[] = []) {
	const filtered = new URLSearchParams([...search].filter(([key]) => allowed.includes(key)))
	filtered.sort()
	return filtered
}

/** The route a URL asks for, as HTML or as RSC. */
function routePath({ pathname }: URL) {
	const path = pathname.startsWith('/RSC/')
		? parseRouteRscPathname(pathname)
		: pathname.length > 1 && pathname.endsWith('/')
			? pathname.slice(0, -1)
			: pathname
	return path !== null && isRoutePath(path) ? path : null
}

function requestPolicy(url: URL, pages: PageRoute[]) {
	const path = routePath(url)
	const policy = path === null ? undefined : matchPage(pages, path)
	return policy && { path: path!, policy }
}

/** Whether the request is for a page with a policy, cached or not. */
export function hasPolicy(request: Request, pages: PageRoute[]) {
	return !!requestPolicy(new URL(request.url), pages)
}

/**
 * A request for a cached page, rebuilt from only what may change the response,
 * or `null` when the request is not for one.
 */
export function toPageRequest(
	request: Request,
	pages: PageRoute[],
): { request: Request; path: string; policy: PagePolicy } | null {
	if (request.method !== 'GET' && request.method !== 'HEAD') {
		return null
	}
	const url = new URL(request.url)
	const isRsc = url.pathname.startsWith('/RSC/')
	// The app may redirect it. `hasPolicy` still counts it: it is never a file
	if (!isRsc && url.pathname.length > 1 && url.pathname.endsWith('/')) {
		return null
	}
	const found = requestPolicy(url, pages)
	if (!found) {
		return null
	}
	const { path, policy } = found
	const search = isRsc ? new URLSearchParams(url.searchParams.get('query') ?? '') : url.searchParams
	const { uncachedParams } = policy
	if (uncachedParams && [...search].some(([name, value]) => uncachedParams(name, value))) {
		return null
	}
	// Every repetition would be a cache entry of its own
	if (policy.searchParams?.some((name) => search.getAll(name).length > 1)) {
		return null
	}
	const query = filterSearch(search, policy.searchParams).toString()
	const targetQuery = isRsc ? new URLSearchParams({ query }).toString() : query
	const target = `${url.origin}${url.pathname}${targetQuery && `?${targetQuery}`}`
	const headers = new Headers({ accept: isRsc ? '*/*' : 'text/html' })
	// Waku's Cloudflare adapter takes its presence to mean production
	const visitor = request.headers.get('cf-visitor')
	if (visitor) {
		headers.set('cf-visitor', visitor)
	}
	// Following a redirect of the page would cache its target under this address
	const init: RequestInit = { method: request.method, headers, redirect: 'manual' }
	return { request: new Request(target, init), path, policy }
}
