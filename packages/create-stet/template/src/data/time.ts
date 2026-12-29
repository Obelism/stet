import { defineData } from '@obelism/stet'

/** Read once, then kept for a minute. Put your own source in `load`. */
export const getTime = defineData({
	name: 'time',
	maxAge: 60,
	tags: () => ['time'],
	load: async () => new Date().toISOString(),
})
