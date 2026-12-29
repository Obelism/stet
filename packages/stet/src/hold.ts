// What was accepted for one data key while its source settles, so that an answer
// that goes back can be refused.
import type { Store } from './revalidation.ts'

export type Versions = Record<string, string | number>

export type Answer = {
	/** Tells answers apart. `null` for no result. */
	id: string
	etag: string
	body: string
	tags: string[]
	versions: Versions
}

type Held = {
	accepted: Omit<Answer, 'body'> & { chunks: number }
	/** Until when an id that was accepted before is refused. */
	superseded: Record<string, number>
	/** The newest version accepted of each entity, and until when that counts. */
	newest: Record<string, { version: string | number; until: number }>
	until: number
	at: number
}

export type Proposal = {
	answer: Answer
	/** What was served before the change, `undefined` when that was nothing. */
	before?: Answer | undefined
	/** When the settle window of the change ends. */
	until: number
	/** A held answer from before this is forgotten, as is `before`. */
	resetAt: number
	/** There is a `before`, left out as it is only needed to start a hold. */
	withheld?: boolean
}

// A value of a Durable Object holds 2 MB, and a character can take 3 bytes
const CHUNK = 500_000

const NOTHING: Answer = { id: 'null', etag: '', body: '', tags: [], versions: {} }

const readBody = (store: Store, chunks: number) =>
	Array.from({ length: chunks }, (_, i) => store.get<string>(`body:${i}`)).join('')

function writeBody(store: Store, body: string, previous: number) {
	const chunks = Math.ceil(body.length / CHUNK)
	for (let i = 0; i < chunks; i++) {
		store.put(`body:${i}`, body.slice(i * CHUNK, (i + 1) * CHUNK))
	}
	for (let i = chunks; i < previous; i++) {
		store.delete(`body:${i}`)
	}
	return chunks
}

const stillAt = <T>(entries: Record<string, T>, until: (entry: T) => number, now: number) =>
	Object.fromEntries(Object.entries(entries).filter(([, entry]) => until(entry) > now))

// A `resetAt` of 0: nothing was ever removed
const stands = (held: Held, resetAt: number, now: number) =>
	held.until > now && (!resetAt || held.at > resetAt)

/**
 * Takes the answer, or gives back the one that stays. `changed` says that it
 * replaced another, `missing` that nothing was done as `before` is needed. It has
 * to run in one piece, without a wait in between.
 */
export function accept(
	store: Store,
	{ answer, before, until, resetAt, withheld }: Proposal,
	now: number,
): { refused?: Answer; changed: boolean; missing?: boolean } {
	let held = store.get<Held>('held')
	const chunks = held?.accepted.chunks ?? 0
	if (held && !stands(held, resetAt, now)) {
		held = undefined
	}
	if (!held && withheld && !resetAt) {
		return { changed: false, missing: true }
	}
	if (!held) {
		// After a reset, what was there before is what had to go
		const { body, ...first } = resetAt ? answer : (before ?? NOTHING)
		held = {
			accepted: { ...first, chunks: writeBody(store, body, chunks) },
			superseded: {},
			newest: Object.fromEntries(
				Object.entries(first.versions).map(([key, version]) => [key, { version, until }]),
			),
			until,
			at: now,
		}
	}
	held.superseded = stillAt(held.superseded, (end) => end, now)
	held.newest = stillAt(held.newest, (entry) => entry.until, now)

	const compared = Object.entries(answer.versions).flatMap(([key, version]) => {
		const known = held.newest[key]
		return known ? [{ older: version < known.version, newer: version > known.version }] : []
	})
	const older = compared.some((entity) => entity.older)
	const newer = compared.some((entity) => entity.newer)
	const same = answer.id === held.accepted.id

	// Something newer in it is a later change, even back to an earlier state
	if (!same && (older || (!newer && answer.id in held.superseded))) {
		const { chunks, ...kept } = held.accepted
		store.put('held', held)
		return { refused: { ...kept, body: readBody(store, chunks) }, changed: false }
	}

	for (const [key, version] of Object.entries(answer.versions)) {
		const known = held.newest[key]
		if (!known || version > known.version) {
			held.newest[key] = { version, until }
		}
	}
	// The stand-in for "nothing was there" has no body to give back
	if (!same || !held.accepted.etag) {
		const { body, ...next } = answer
		if (!same) {
			held.superseded[held.accepted.id] = until
			delete held.superseded[answer.id]
		}
		held.accepted = { ...next, chunks: writeBody(store, body, held.accepted.chunks) }
	}
	// Never later than the changes what is held belongs to
	held.until = Math.max(held.until, until)
	held.at = now
	store.put('held', held)
	return { changed: !same }
}

export const heldUntil = (store: Store) => store.get<Held>('held')?.until

export function peek(store: Store, resetAt: number, now: number): Answer | undefined {
	const held = store.get<Held>('held')
	if (!held || !stands(held, resetAt, now)) {
		return
	}
	const { chunks, ...kept } = held.accepted
	return { ...kept, body: readBody(store, chunks) }
}
