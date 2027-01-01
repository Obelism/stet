/**
 * `refresh` of a cached result leaves 20% of the limit, `miss` leaves 10% and
 * waits briefly for room, `direct` (outside a `load`) may use it all.
 */
export type Priority = 'refresh' | 'miss' | 'direct'

/** A source's rate limit window, as `readBudget` reports it. */
export type Budget = {
	/** Calls a window allows. */
	limit: number
	/** Calls left in this window. */
	remaining: number
	/** When the window resets: milliseconds since 1970, as `Date.now()`, not seconds. */
	resetAt: number
}

export type BudgetState = Budget & { guessed?: boolean }

/** Share of the limit each priority has to leave for the ones above it. */
export const FLOORS: Record<Priority, number> = {
	refresh: 0.2,
	miss: 0.1,
	direct: 0,
}

// Until the source reports the real window
const GUESSED_WINDOW = 60_000

export function takeFromBudget(
	state: BudgetState | undefined,
	priority: Priority,
	now: number,
): { state: BudgetState | undefined; allowed: boolean; retryAt: number } {
	if (!state) {
		return { state, allowed: true, retryAt: now }
	}
	const current =
		now < state.resetAt
			? state
			: { limit: state.limit, remaining: state.limit, resetAt: now + GUESSED_WINDOW, guessed: true }
	const allowed = current.remaining > Math.floor(current.limit * FLOORS[priority])
	return {
		state: allowed ? { ...current, remaining: current.remaining - 1 } : current,
		allowed,
		retryAt: allowed ? now : current.resetAt,
	}
}

export function reportBudget(state: BudgetState | undefined, budget: Budget): BudgetState {
	if (
		!state ||
		state.guessed ||
		budget.limit !== state.limit ||
		budget.resetAt > state.resetAt + 1000
	) {
		return budget
	}
	// Responses arrive out of order, so within a window the lowest count wins
	return budget.resetAt < state.resetAt - 1000
		? state
		: { ...state, remaining: Math.min(state.remaining, budget.remaining) }
}
