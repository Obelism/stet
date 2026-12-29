import { env } from 'cloudflare:workers'
import { getRequest } from 'waku/router/server'
import { contentEnvironment } from '../cms/delivery.ts'
import { numbersTarget, ORGANIZATION, SPACE } from '../numbers-target.ts'

/**
 * `data-storage="none"` stores nothing in the browser, so no consent is asked.
 * A fresh clone has no token and sends nothing.
 */
export function Numbers() {
	const environment =
		env.CONTENT_DELIVERY_TOKEN &&
		numbersTarget({
			// The visitor's, also in a cached page: Stet caches per host
			hostname: new URL(getRequest().url).hostname,
			dev: import.meta.env.DEV,
			space: env.CONTENT_SPACE_ID,
			previewHostname: env.NUMBERS_PREVIEW_HOSTNAME,
			environment: contentEnvironment(),
		})
	if (!environment) {
		return null
	}
	return (
		<script
			async
			src="https://numbers.obelism.studio/script.js"
			data-organization={ORGANIZATION}
			data-space={SPACE}
			data-environment={environment}
			data-storage="none"
		/>
	)
}
