import type { Pending } from './schedule.ts'

/** The synchronous KV storage of a Durable Object. */
export type Store = {
	get<T>(key: string): T | undefined
	put<T>(key: string, value: T): void
	delete(key: string): void
	list<T>(options: { prefix: string }): Iterable<[string, T]>
}

/** The rows of one prefix, by the rest of their key. */
class Group<T> {
	readonly prefix: string
	protected store: Store
	protected rows = new Map<string, T>()

	constructor(store: Store, prefix: string) {
		this.store = store
		this.prefix = prefix
	}

	get size() {
		return this.rows.size
	}

	get(name: string) {
		return this.rows.get(name)
	}

	entries() {
		return this.rows.entries()
	}

	values() {
		return this.rows.values()
	}

	put(name: string, value: T) {
		this.store.put(this.prefix + name, value)
		this.rows.set(name, value)
	}

	delete(name: string) {
		if (this.rows.has(name)) {
			this.store.delete(this.prefix + name)
			this.rows.delete(name)
		}
	}

	/** Takes over what is stored already. */
	load(rows: [string, T][]) {
		this.rows = new Map(rows)
	}
}

/** When something happened to a tag, in the order it did. */
export class Times extends Group<number> {
	/** None is later. */
	latest = -Infinity

	override put(name: string, at: number) {
		this.store.put(this.prefix + name, at)
		// To the end of the order
		this.rows.delete(name)
		this.rows.set(name, at)
		this.latest = Math.max(this.latest, at)
	}

	/** Costs what it forgets, not what there is. */
	forgetUntil(until: number) {
		for (const [name, at] of this.rows) {
			if (at > until) {
				return
			}
			this.delete(name)
		}
	}

	override load(rows: [string, number][]) {
		super.load(rows.sort(([, a], [, b]) => a - b))
		this.latest = rows.at(-1)?.[1] ?? -Infinity
	}
}

/**
 * What the `Revalidator` has stored, held in memory: every page and every read that
 * is not cached asks this one object, and a row takes 100 times as long from its
 * storage. Nothing else writes there, so the two can't differ.
 */
export class Rows {
	/** By the tag as given. All others by the lowercase tag, as Cloudflare matches them. */
	readonly tag: Group<Pending>
	readonly changed: Times
	readonly purged: Times
	readonly again: Times
	readonly flushed: Times
	readonly over: Times
	private single: Group<unknown>
	private store: Store

	constructor(store: Store) {
		this.store = store
		this.tag = new Group(store, 'tag:')
		this.changed = new Times(store, 'changed:')
		this.purged = new Times(store, 'purged:')
		this.again = new Times(store, 'again:')
		this.flushed = new Times(store, 'flushed:')
		this.over = new Times(store, 'over:')
		this.single = new Group(store, '')
		this.load()
	}

	/** Again after a transaction was rolled back, which memory is not. */
	load() {
		const found = new Map<string, [string, never][]>()
		for (const [key, value] of this.store.list<never>({ prefix: '' })) {
			const at = key.indexOf(':') + 1
			const prefix = key.slice(0, at)
			const rows = found.get(prefix) ?? []
			rows.push([key.slice(at), value])
			found.set(prefix, rows)
		}
		for (const group of [
			this.tag,
			this.changed,
			this.purged,
			this.again,
			this.flushed,
			this.over,
			this.single,
		]) {
			group.load(found.get(group.prefix) ?? [])
		}
	}

	get<T>(key: string) {
		return this.single.get(key) as T | undefined
	}

	put<T>(key: string, value: T) {
		this.single.put(key, value)
	}

	delete(key: string) {
		this.single.delete(key)
	}
}
