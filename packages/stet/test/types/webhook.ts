import * as v from 'valibot'
import { z } from 'zod'
import { createWebhook, type WebhookOptions } from '../../src/index.ts'

const secret = () => 'secret'
const header = 'X-Signature'
const verify = () => true

// Fails on `any` too
type Is<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
const is = <A, B>(..._: Is<A, B> extends true ? [] : [never]) => {}

createWebhook({
	secret,
	header,
	schema: z.object({ handle: z.string() }),
	tags: (payload, headers) => {
		is<typeof payload, { handle: string }>()
		return [payload.handle, headers.get('x-topic')!]
	},
})
createWebhook({
	verify,
	schema: v.object({ handle: v.string() }),
	tags: (payload) => {
		is<typeof payload, { handle: string }>()
		return [payload.handle]
	},
})

// The output of a transform, not the input
createWebhook({
	secret,
	header,
	schema: z.object({ id: z.string().transform(Number) }),
	tags: ({ id }) => {
		is<typeof id, number>()
		return []
	},
})
createWebhook({
	secret,
	header,
	schema: v.pipe(
		v.string(),
		v.transform((value) => value.length),
	),
	tags: (length) => {
		is<typeof length, number>()
		return []
	},
})

createWebhook({
	secret,
	header,
	tags: (payload) => {
		is<typeof payload, unknown>()
		return []
	},
})
createWebhook({ verify, tags: () => [] })

const declared = (_: unknown, headers: Headers) => [headers.get('x-topic')!]
createWebhook({ secret, header, tags: declared })
createWebhook({ verify, schema: z.string(), tags: declared })

const options: WebhookOptions = { secret, header, tags: declared }
createWebhook(options)

createWebhook({
	secret,
	header,
	schema: z.object({ handle: z.string() }),
	// @ts-expect-error not a key of the payload
	tags: (payload) => [payload.id],
})
// @ts-expect-error a payload without a schema is unknown
createWebhook({ secret, header, tags: (payload) => [payload.handle] })
// @ts-expect-error nothing checks this type
createWebhook({ secret, header, tags: (payload: { handle: string }) => [payload.handle] })
// @ts-expect-error not a Standard Schema
createWebhook({ secret, header, schema: {}, tags: () => [] })
// @ts-expect-error tags are strings
createWebhook({ secret, header, tags: () => [1] })
// @ts-expect-error a misspelled option
createWebhook({ secret, header, tags: () => [], shema: z.string() })
// @ts-expect-error neither secret nor verify
createWebhook({ tags: () => [] })
// @ts-expect-error both
createWebhook({ secret, header, verify, tags: () => [] })
// @ts-expect-error a header without a secret
createWebhook({ header, tags: () => [] })
