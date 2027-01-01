import { cache } from 'react'
import { checkNumber, checkSeconds } from './check-number.ts'
import { collector, loadContext, requestState } from './context.ts'
import {
	DATA_REMOVED_HEADER,
	DATA_STATE_HEADER,
	DATA_TAGS_HEADER,
	DATA_UNKNOWN_HEADER,
	entrypoints,
	env,
	isDev,
	isUncachedRuntime,
	neverRan,
	type DataProps,
} from './env.ts'
import { exportsLines } from './lifecycle.ts'
import { deserialize, serialize, serializeArgs } from './serialize.ts'
import { refuseStaticElement } from './static-element.ts'
import { encodeTag, fittingTags } from './tags.ts'
import type { Versions } from './hold.ts'

/** What `defineData` takes. */
export type DataOptions<Args, Result> = {
	/** Unique in the app: results are cached under it. */
	name: string
	/** Bump when the shape of the result changes. @default 1 */
	version?: number
	/** Whether a cached result may be read by another deployment. @default true */
	crossVersion?: boolean
	/** Seconds a result is served without asking the source. */
	maxAge: number
	/** Seconds after that in which it is served when the source fails. @default 604800, 7 days */
	staleIfError?: number
	/**
	 * Also from the arguments, give a tag that any change to the result is
	 * announced with: an old answer, or a `null`, may carry no other.
	 */
	tags: (result: Result, args: Args) => string[]
	/**
	 * Reads from the source, for everyone: it can't see the request. The result
	 * has to be data, without functions or class instances.
	 */
	load: (args: Args) => Promise<Result>
	/**
	 * How new each thing in a result is, such as `{ 'product-1': updatedAt }`.
	 * While the source settles, a result with an older one than was served is
	 * refused, and one with a newer one is taken at once. No versions by default.
	 */
	versions?: (result: Result, args: Args) => Versions
}

/** A definition whatever its types, as the registry holds them all. */
export type DataDefinition = {
	name: string
	version: number
	crossVersion: boolean
	maxAge: number
	staleIfError: number
	// Method syntax takes the narrower types of each definition
	tags(result: unknown, args: unknown): string[]
	load(args: unknown): Promise<unknown>
	versions(result: unknown, args: unknown): Versions
}

export const registry = new Map<string, DataDefinition>()

/** No result: the source failed and nothing cached could stand in. */
export class DataUnavailableError extends Error {
	override name = 'DataUnavailableError'
}

/** A new object every time a module runs, set by the Vite plugin. */
type Module = { file: string }

const mark = <T>(name: string) => (globalThis as Record<symbol, unknown>)[Symbol.for(name)] as T

const sites = new Map<string, Module>()
const unmarked = new Map<string, Module>()
let started = false
let changes: unknown
let isStatic = false

/** `static: true`: the Worker has no cache to read data through. */
export const setStatic = (value: boolean) => {
	isStatic = value
}

/** On every request. A name that is new from then on may be missing in another isolate. */
export const markStarted = () => {
	followChanges()
	started = true
}

/** `waku dev` says which files changed, then runs what they touch again. */
function followChanges() {
	const next = mark<{ files: string[] } | undefined>('stet.changes')
	if (next === changes) {
		return
	}
	changes = next
	started = false
	for (const [name, { file }] of sites) {
		if (next?.files.includes(file)) {
			sites.delete(name)
		}
	}
}

/** What the plugin does not mark, such as `node_modules`, is told from the stack. */
function caller() {
	const at: { stack?: string } = {}
	Error.captureStackTrace(at, defineData)
	const frame = /\(?([^()\s]+?):\d+:\d+\)?$/m.exec(at.stack ?? '')
	const file = frame?.[1] ?? 'an unknown file'
	const module = unmarked.get(file) ?? { file }
	unmarked.set(file, module)
	return module
}

const importHint = (file: string) =>
	file.startsWith('src/')
		? `\`import './${file.slice(4).replace(/\.\w+$/, '')}'\``
		: 'an import of it'

function register(definition: DataDefinition) {
	followChanges()
	const { name } = definition
	const module = mark<Module | undefined>('stet.module') ?? caller()
	const known = sites.get(name)
	// The same file, run again, is a reload
	if (known && !(isDev() && known !== module && known.file === module.file)) {
		throw new Error(
			`defineData: "${name}" is defined twice, in ${known.file} and in ${module.file}. Names have to be unique`,
		)
	}
	if (!known && started) {
		throw new Error(
			`defineData: "${name}" in ${module.file} was defined after the Worker started, so the Data entrypoint could miss it. Stet finds the files that import defineData themselves: for one that uses a helper, add ${importHint(module.file)} to src/stet.ts, or import it in your own Worker entry${isDev() ? ', then save that file again' : ''}`,
		)
	}
	sites.set(name, module)
	registry.set(name, definition)
	return module.file
}

const warnedUntagged = new WeakSet<DataDefinition>()

/** An answer without a tag can't be revalidated, so what appears later stays missing. */
function warnUntagged(definition: DataDefinition, result: unknown) {
	const empty = Array.isArray(result) && !result.length
	const { name, maxAge } = definition
	if ((result != null && !empty) || maxAge <= 0 || isStatic || warnedUntagged.has(definition)) {
		return
	}
	warnedUntagged.add(definition)
	console.warn(
		`Data "${name}" answered ${empty ? 'an empty list' : result} with no tags. Deployed, that answer is cached for its maxAge of ${maxAge} seconds and revalidateTags can't refresh it, so what is added later stays missing. Give such an answer a tag from the arguments of load, the second argument of tags`,
	)
}

// Only the last segment: a slug such as `undefined-behaviour` is no mistake
const MISSING_VALUE = /(?:^|[:/-])(?:undefined|null|NaN|\[object(?: |%20)Object\])$/

const warnedTag = new WeakSet<DataDefinition>()

function warnBrokenTag(definition: DataDefinition, tags: string[]) {
	const tag = tags.find((candidate) => MISSING_VALUE.test(candidate))
	if (tag === undefined || warnedTag.has(definition)) {
		return
	}
	warnedTag.add(definition)
	console.warn(
		`Data "${definition.name}" has the tag "${tag}", as if a value was missing where tags built it. Revalidating the tag you meant would not refresh this`,
	)
}

const requestMemo = cache(() => new Map<string, Promise<unknown>>())

/** Runs `load` in this isolate, with arguments and result as the cache would pass them. */
async function loadDirect(definition: DataDefinition, args: string) {
	const input = deserialize(args)
	const load = () => loadContext.run({ priority: 'miss' }, () => definition.load(input))
	// As in the Data entrypoint, whose results are for everyone: `load` can't read the request
	const state = requestState.getStore()
	const result = await (state ? state.outside(load) : load())
	return { input, result: deserialize(serialize(result, definition.name)) }
}

async function readData(definition: DataDefinition, args: string) {
	const { name, version } = definition
	const props: DataProps = { name, version, args }
	if (!definition.crossVersion) {
		props.build = env.VERSION.id
	}
	const uncached = async () => {
		const { input, result } = await loadDirect(definition, args)
		const tags = definition.tags(result, input)
		return {
			read: `${name} uncached`,
			result,
			tags,
			degraded: true,
			settling: false,
			unknown: false,
			removed: false,
		}
	}
	let response: Response
	try {
		response = await entrypoints
			.Data({ props })
			.fetch(`https://data.internal/${encodeURIComponent(name)}`)
	} catch (error) {
		console.warn({ message: 'data entrypoint failed', data: name, error: String(error) })
		return uncached()
	}
	const state = response.headers.get(DATA_STATE_HEADER)
	// Mid rollout, Data can still be the version without this definition. Seen on
	// a first deploy: an empty 500, without Data having run
	if (state === 'unregistered' || neverRan(response)) {
		console.warn({ message: 'data entrypoint did not answer', data: name, state })
		await response.body?.cancel()
		return uncached()
	}
	if (!response.ok) {
		const reason = response.status === 500 ? `: ${await response.text()}` : ''
		throw new DataUnavailableError(`Data "${name}" is unavailable${reason}`)
	}
	const unknown = response.headers.has(DATA_UNKNOWN_HEADER)
	return {
		// The name, its state, what it said and whether the cache had it
		read: `${name} ${state} ${response.headers.get('ETag')?.match(/[0-9a-f]{8}/)?.[0]} ${response.headers.get('Cf-Cache-Status')}`,
		result: deserialize(await response.text()),
		tags: response.headers.get(DATA_TAGS_HEADER)?.split(',') ?? [],
		degraded: response.headers.get('Cf-Cache-Status') === 'STALE' || state === 'fallback',
		settling: state === 'settling' && !unknown,
		unknown,
		removed: response.headers.has(DATA_REMOVED_HEADER),
	}
}

/** The source's answer for what the visitor saved. It is not stored. */
async function readSaved(definition: DataDefinition, args: string, tags: string[]) {
	const state = requestState.getStore()
	const fresh = state?.fresh
	if (!fresh || (fresh.tags && !tags.some((tag) => fresh.tags!.has(tag.toLowerCase())))) {
		return
	}
	try {
		return await loadDirect(definition, args)
	} catch (error) {
		if (!state.warned) {
			state.warned = true
			console.warn({
				message: 'fresh data not read, cached answer used',
				data: definition.name,
				error: String(error),
			})
		}
	}
}

async function fetchData(definition: DataDefinition, args: string) {
	const current = collector.getStore()
	try {
		const { read, result, tags, degraded, settling, unknown, removed } = await readData(
			definition,
			args,
		)
		if (current) {
			current.degraded ||= degraded
			current.settling ||= !!settling
			current.unknown ||= unknown
			current.removed ||= !!removed
			current.reads.push(read)
			for (const tag of tags) {
				current.tags.add(tag)
			}
		}
		const saved = await readSaved(definition, args, tags)
		return saved ? saved.result : result
	} catch (error) {
		if (current) {
			current.degraded = true
		}
		if (error instanceof DataUnavailableError) {
			throw error
		}
		throw new DataUnavailableError(`Data "${definition.name}" is unavailable`, { cause: error })
	}
}

/** Optional when `load` takes nothing, or may get `undefined`. */
type CallArgs<Args> = undefined extends Args ? [args?: Args] : [args: Args]

/**
 * A cached read of a source. Call it at the top of a module, then call the
 * function it returns where the data is needed.
 *
 * @example
 * export const getProduct = defineData({
 * 	name: 'product',
 * 	maxAge: 300,
 * 	tags: (_, handle: string) => [`product:${handle}`],
 * 	load: (handle: string) => shop.product(handle),
 * })
 */
export function defineData<Args, Result>(
	options: DataOptions<Args, Result>,
): (...args: CallArgs<Args>) => Promise<Result> {
	const { name, maxAge, version = 1, staleIfError = 7 * 86_400 } = options
	checkSeconds(`defineData "${name}": \`maxAge\``, maxAge)
	checkSeconds(`defineData "${name}": \`staleIfError\``, staleIfError)
	// `NaN` is never equal to itself, so the Data entrypoint would not know it
	checkNumber(`defineData "${name}": \`version\``, version, Number.isFinite, 'a finite number')
	const definition: DataDefinition = {
		crossVersion: true,
		versions: () => ({}),
		...options,
		version,
		staleIfError,
		tags: (result: unknown, args: unknown) =>
			options.tags(result as Result, args as Args).map(encodeTag),
	}
	const file = register(definition)

	return async (...[args]: CallArgs<Args>) => {
		if (loadContext.getStore()) {
			throw new Error(`Data "${definition.name}" cannot be called inside a load`)
		}
		refuseStaticElement(`Data "${definition.name}"`)
		const serialized = serializeArgs(args, definition.name)
		if (isUncachedRuntime()) {
			try {
				const { input, result } = await loadDirect(definition, serialized)
				// The build renders static pages, whose tags nothing reads
				if (isDev()) {
					const tags = fittingTags(definition.tags(result, input))
					if (tags.length) {
						warnBrokenTag(definition, tags)
					} else {
						warnUntagged(definition, result)
					}
				}
				return result as Result
			} catch (error) {
				// The overlay and Waku's log leave the cause out
				console.error(error)
				// As in production, plus the reason
				throw new DataUnavailableError(`Data "${definition.name}" is unavailable: ${error}`, {
					cause: error,
				})
			}
		}
		if (isStatic) {
			throw new Error(
				`Data "${definition.name}" of ${file} is read while a request is handled, but stet({ static: true }) has no cache for it. Remove static: true in waku.config.ts. The Wrangler config then also needs:\n\n${exportsLines()}`,
			)
		}
		// A read from before `updateTags` must not answer one after it
		const revision = requestState.getStore()?.revision ?? 0
		const key = `${revision}\n${definition.name}\n${serialized}`
		const memo = requestMemo()
		let result = memo.get(key)
		if (!result) {
			result = fetchData(definition, serialized)
			memo.set(key, result)
		}
		return result as Promise<Result>
	}
}
