import { waitUntil } from 'cloudflare:workers'
import { loadContext } from './context.ts'
import { registry, type DataDefinition } from './define-data.ts'
import {
	DATA_REMOVED_HEADER,
	DATA_STATE_HEADER,
	DATA_TAGS_HEADER,
	DATA_UNKNOWN_HEADER,
	env,
	RAN_HEADER,
	type DataProps,
} from './env.ts'
import { PurgeableEntrypoint } from './purge.ts'
import type { Answer } from './hold.ts'
import { FALLBACK_TTL, SHORT_MAX_AGE } from './revalidation.ts'
import {
	consistentSource,
	heldAnswer,
	holdAnswer,
	repurge,
	settleSeconds,
	settling,
	suspectData,
} from './revalidator.ts'
import { deserialize, matchesEtag, serialize, sha256 } from './serialize.ts'
import { fittingTags } from './tags.ts'

// Of a result that is likely wrong: a fallback, or a suspect one
const UNKNOWN_MAX_AGE = 10
const REWRITE_AFTER_MS = 86_400_000
const KV_MIN_TTL = 60
// Before a second load is asked whether something is really gone
const CONFIRM_GONE_MS = 500

/**
 * `at` is when its load started. `related` also holds the tags of earlier
 * answers, while the source settles.
 */
type Copy = { etag: string; tags: string[]; body: string; at: number; related?: string[] }
/** What is left of a copy when the answer became `null`, while the source settles. */
type Gone = { related: string[]; at: number }

const noStore = (status: number, message: string, headers?: Record<string, string>) =>
	new Response(message, {
		status,
		headers: { 'Cache-Control': 'no-store', [RAN_HEADER]: '1', ...headers },
	})

async function readCopy(key: string) {
	try {
		const stored = await env.DATA_FALLBACK.get(key)
		return stored ? (JSON.parse(stored) as Copy | Gone) : undefined
	} catch (error) {
		console.warn({ message: 'fallback copy unreadable', error: String(error) })
	}
}

/** The tags of the copy, and of the answers before it while the source settles. */
const tagsOf = (copy: Copy | Gone | undefined) =>
	copy && ('body' in copy ? (copy.related ?? copy.tags) : copy.related)

const sameTags = (a: string[] = [], b: string[] = []) =>
	a.length === b.length && a.every((tag) => b.includes(tag))

/**
 * Nothing is kept for what does not exist, or unknown handles would fill KV. Only
 * what did exist leaves its tags behind, so the next `null` still counts them.
 */
async function forget(key: string, previous: Copy | Gone | undefined, related?: string[]) {
	if (!previous) {
		return
	}
	if (!related) {
		await env.DATA_FALLBACK.delete(key)
		return
	}
	// Twice the window, rewritten halfway: it never ends before the window does
	const ttl = Math.max(KV_MIN_TTL, 2 * settleSeconds())
	const at = Date.now()
	if ('body' in previous || at - previous.at >= ttl * 500 || !sameTags(previous.related, related)) {
		await env.DATA_FALLBACK.put(key, JSON.stringify({ related, at }), { expirationTtl: ttl })
	}
}

/** What was served before a change, as the copy has it. */
function fromCopy(definition: DataDefinition, input: unknown, copy: Copy | Gone | undefined) {
	if (!copy || !('body' in copy)) {
		return
	}
	const { etag, tags, body } = copy
	let versions = {}
	try {
		versions = definition.versions(deserialize(body), input)
	} catch (error) {
		console.warn({ message: 'fallback copy without versions', error: String(error) })
	}
	return { id: etag, etag, body, tags, versions }
}

async function remember(
	key: string,
	copy: Copy,
	previous: Copy | Gone | undefined,
	removedAt: number,
) {
	if (
		previous &&
		'body' in previous &&
		previous.at > removedAt &&
		previous.etag === copy.etag &&
		copy.at - previous.at < REWRITE_AFTER_MS &&
		sameTags(previous.related, copy.related)
	) {
		return
	}
	await env.DATA_FALLBACK.put(key, JSON.stringify(copy), { expirationTtl: FALLBACK_TTL })
}

/** What was served for this key, unless that was nothing or a removal took it. */
async function stillThere(
	definition: DataDefinition,
	input: unknown,
	key: string,
	previous: Copy | Gone | undefined,
) {
	const earlier = tagsOf(previous)
	const { window, removedAt } = await settling(earlier ?? definition.tags(null, input))
	const held = window && (await heldAnswer(key, window.resetAt))
	const removed = !!previous && previous.at <= removedAt
	const answer = held?.etag ? held : removed ? undefined : fromCopy(definition, input, previous)
	return answer && answer.id !== 'null' && answer.body !== 'null'
		? { answer, window, tags: earlier ?? definition.tags(null, input) }
		: undefined
}

const headersFor = (
	definition: DataDefinition,
	{ etag, tags }: Pick<Copy, 'etag' | 'tags'>,
	state: 'fresh' | 'settling' | 'fallback',
	/** Just removed: nothing is kept for when the source fails. */
	removed: boolean,
	unknown?: boolean,
) => ({
	'Content-Type': 'application/json',
	'Cache-Control': `public, max-age=${state === 'fresh' ? definition.maxAge : Math.min(definition.maxAge, unknown ? UNKNOWN_MAX_AGE : SHORT_MAX_AGE)}, stale-if-error=${removed ? 0 : definition.staleIfError}`,
	...(removed && { [DATA_REMOVED_HEADER]: '1' }),
	...(unknown && { [DATA_UNKNOWN_HEADER]: '1' }),
	// A 304 only updates `Cache-Control`, so each state needs an ETag of its own,
	// as does a fresh one that says it was removed. A 304 can't drop the unknown mark
	ETag: `"${state}-${unknown ? 'unknown-' : ''}${removed && state === 'fresh' ? 'removed-' : ''}${etag.slice(1)}`,
	[RAN_HEADER]: '1',
	[DATA_STATE_HEADER]: state,
	// Cache-Tag is stripped from hits, the caller needs the tags
	...(tags.length && { 'Cache-Tag': tags.join(','), [DATA_TAGS_HEADER]: tags.join(',') }),
})

/** The entrypoint that reads and caches data. Export it from your Worker. */
export class Data extends PurgeableEntrypoint<DataProps> {
	override async fetch(request: Request) {
		const { name, version, args, build } = this.ctx.props
		const definition = registry.get(name)
		if (!definition || definition.version !== version) {
			return noStore(500, `"${name}" v${version} is not registered in the Data entrypoint`, {
				[DATA_STATE_HEADER]: 'unregistered',
			})
		}
		const key = `${name}:${version}:${build ?? ''}:${await sha256(args)}`
		const ifNoneMatch = request.headers.get('If-None-Match')
		const priority = ifNoneMatch ? 'refresh' : 'miss'
		const input = deserialize(args)

		const load = () => loadContext.run({ priority }, () => definition.load(input))
		const failed = (error: unknown) =>
			console.error({ message: 'data load failed', data: name, priority, error: String(error) })

		const startedAt = Date.now()
		// Needed whatever the load does, so not after it. It never rejects
		const stored = readCopy(key)
		// Another load may have stored the first one in the meantime
		const storedByNow = async () => (await stored) ?? (await readCopy(key))
		let result: unknown
		try {
			result = await load()
		} catch (error) {
			failed(error)
			const copy = await storedByNow()
			// The copy is up to a minute behind what another location may have shown
			const { window, removedAt } = await settling(tagsOf(copy) ?? [])
			const held = window && (await heldAnswer(key, window.resetAt))
			// Failing a refresh makes the cache keep what it has, which may be behind
			// what is held
			const kept = copy && 'body' in copy && copy.at > removedAt ? copy : undefined
			const served = held?.etag && (ifNoneMatch || kept) ? held : ifNoneMatch ? undefined : kept
			if (!served) {
				return noStore(503, 'Source unavailable')
			}
			// Its ETag is its own, so a recovered source can never answer 304 to it
			return new Response(served.body, {
				// Unless the revalidator answered, it may be what was removed
				headers: headersFor(
					definition,
					served,
					'fallback',
					!!window?.resetAt || !!window?.unavailable,
				),
			})
		}

		const previous = result == null ? await storedByNow() : await stored
		if (result == null) {
			const there = await stillThere(definition, input, key, previous)
			if (there) {
				await new Promise((resolve) => setTimeout(resolve, CONFIRM_GONE_MS))
				// A failed load confirms nothing either
				const again = await load().then(
					(value) => value != null,
					(error) => (failed(error), true),
				)
				// Unless it was removed in the meantime
				if (again && (await settling(there.tags)).removedAt < startedAt) {
					const { answer, window } = there
					console.warn({ message: 'one empty answer not believed', data: name })
					const state = window ? 'settling' : 'fallback'
					const headers = headersFor(
						definition,
						answer,
						state,
						!!window?.resetAt || !!window?.unavailable,
						window?.unavailable,
					)
					return matchesEtag(ifNoneMatch, headers.ETag)
						? new Response(null, { status: 304, headers })
						: new Response(answer.body, { headers })
				}
			}
		}

		let body: string
		let tags: string[]
		let versions: Answer['versions']
		try {
			versions = definition.versions(result, input)
			body = serialize(result, name)
			tags = fittingTags(definition.tags(result, input))
		} catch (error) {
			console.error({ message: 'data result rejected', data: name, error: String(error) })
			return noStore(500, String(error))
		}

		const etag = `"${await sha256(body)}"`
		let answer: Answer = { id: result == null ? 'null' : etag, etag, body, tags, versions }
		// Asked after the load, so a change during it is seen. An answer may lack
		// the tag that changed, such as a list without the item: the tags of the
		// previous answer count too
		const earlier = tagsOf(previous) ?? []
		const known = [...new Set([...tags, ...earlier])]
		const { window, removedAt } = await settling(known)
		const consistent = consistentSource()
		const suspect = suspectData(window, startedAt)
		// A removal during the load: the answer may be what was removed
		const outdated = removedAt >= startedAt
		let consulted = consistent ? !suspect : !window?.unavailable
		if (!consistent && !outdated && window?.changedAt !== undefined) {
			const outcome = await holdAnswer(key, {
				answer,
				before:
					previous && previous.at > removedAt ? fromCopy(definition, input, previous) : undefined,
				until: window.changedAt + settleSeconds() * 1000,
				resetAt: window.resetAt,
			})
			consulted = !!outcome
			answer = outcome?.refused ?? answer
			if (outcome?.changed) {
				waitUntil(repurge(known))
			}
		}
		const all = [...new Set([...known, ...answer.tags])]
		const related = window && all.length > answer.tags.length ? all : undefined
		// Read soon after a removal, a lagging source may still have what was removed
		const tooSoon = removedAt >= startedAt - (consistent ? 0 : settleSeconds() * 1000)
		// An answer that may be old does not replace a copy
		if (answer.id !== 'null' ? !tooSoon && (consulted || !previous) : !outdated && consulted) {
			waitUntil(
				answer.id === 'null'
					? forget(key, previous, window ? all : undefined)
					: remember(
							key,
							{ etag: answer.etag, tags: answer.tags, body: answer.body, at: startedAt, related },
							previous,
							removedAt,
						),
			)
		}
		const headers = headersFor(
			definition,
			answer,
			suspect || outdated ? 'settling' : 'fresh',
			outdated || !!window?.resetAt,
			window?.unavailable,
		)
		if (outdated) {
			return new Response(answer.body, { headers: { ...headers, 'Cache-Control': 'no-store' } })
		}
		// Stored after the invalidate, no hold and no second one would correct it
		if (consistent && suspect && !window?.unavailable) {
			headers['Cache-Control'] = 'public, max-age=1, stale-if-error=0'
		}
		if (matchesEtag(ifNoneMatch, headers.ETag)) {
			return new Response(null, { status: 304, headers })
		}
		return new Response(answer.body, { headers })
	}
}
