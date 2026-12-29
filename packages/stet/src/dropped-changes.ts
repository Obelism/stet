// Vite's watcher reports one change of a file per 50 ms and forgets the others, so
// of two saves right after each other the first would stay served.
import { readFileSync, statSync } from 'node:fs'
import type { Plugin } from 'vite'

const SOURCE = /\.(?:[tj]sx?|[mc][tj]s)$/
/** Longer than the watcher's throttle, so nothing it forgot comes after. */
const AFTER = 100

/** When and what. Undefined for a file that is gone. */
function state(file: string) {
	try {
		return `${statSync(file, { bigint: true }).mtimeNs}\n${readFileSync(file, 'utf8')}`
	} catch {
		return undefined
	}
}

export function droppedChangesPlugin(): Plugin {
	return {
		name: 'stet:dropped-changes',
		configureServer({ watcher }) {
			const pending = new Map<string, NodeJS.Timeout>()
			const lookAgain = (file: string) => {
				if (!SOURCE.test(file)) {
					return
				}
				// Before Vite reads it, which it only does asynchronously
				const reported = state(file)
				clearTimeout(pending.get(file))
				const timer = setTimeout(() => {
					pending.delete(file)
					const now = state(file)
					if (now !== undefined && now !== reported) {
						watcher.emit('change', file)
					}
				}, AFTER)
				timer.unref?.()
				pending.set(file, timer)
			}
			watcher.on('add', lookAgain).on('change', lookAgain)
		},
	}
}
