import { defineData } from '../../src/define-data.ts'

const base = { maxAge: 1, tags: () => [] }

const nothing = defineData({ ...base, name: 'nothing', load: async () => 1 })
export const read: Promise<number> = nothing()

const one = defineData({ ...base, name: 'one', load: async (slug: string) => slug })
export const slug: Promise<string> = one('a')
// @ts-expect-error the argument is required
one()
// @ts-expect-error of this type
one(1)

const none = defineData({ ...base, name: 'null', load: async (_: null) => 1 })
export const passed = none(null)
// @ts-expect-error what was declared stays required
none()
