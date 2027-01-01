/** For options that are checked when they are set, so a wrong one fails at start-up. */
export function checkNumber(
	option: string,
	value: unknown,
	valid: (value: number) => boolean,
	rule: string,
) {
	if (typeof value !== 'number' || !valid(value)) {
		const shown = typeof value === 'string' ? `'${value}'` : String(value)
		throw new Error(`${option} has to be ${rule}, not ${shown}`)
	}
}

// Whole: Cloudflare ignores a `max-age` or `stale-while-revalidate` with a fraction.
// Safe: a larger one is written as `1e+21`
export const isSeconds = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0

export const SECONDS_RULE = 'a whole number of seconds, 0 or more'

export const checkSeconds = (option: string, value: unknown) =>
	checkNumber(option, value, isSeconds, SECONDS_RULE)
