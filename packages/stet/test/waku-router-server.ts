/** Stands in for Waku, which only loads with the `react-server` condition. */
export const staticElement: { id?: string } = {}

export function requestRedirect(to: string) {
	if (staticElement.id) {
		console.warn(
			`[waku] requestRedirect() ran while rendering a static element (${staticElement.id}). Static output is cached.`,
		)
	}
	throw new Error('Invalid redirect location: ' + to)
}
