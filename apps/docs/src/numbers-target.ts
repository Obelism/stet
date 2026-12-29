// Obelism Numbers of this site. A copy of it reports nothing: put your own ids
// and hostname here to count your visitors
export const ORGANIZATION = 'org_119466XMRVU92QPQA1TN4UXR1K'
export const SPACE = 'space_WOE6XU96OVKB5O0BY9HTEQRCSL'
const HOSTNAME = 'stet.obelism.studio'

/** The Numbers environment to report to, `null` for none. */
export function numbersTarget(request: {
	hostname: string
	dev: boolean
	/** The Content space this build reads. */
	space: string
	previewHostname: string | undefined
	environment: 'develop' | 'staging' | 'production'
}) {
	if (request.hostname === HOSTNAME) {
		return request.environment
	}
	const ours =
		request.hostname === request.previewHostname || (request.dev && request.space === SPACE)
	return ours ? 'develop' : null
}
