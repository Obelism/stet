import { describe, expect, it } from 'vitest'
import { routeIntentStatus } from '../src/rsc-intent.ts'

const read = (payload: string) => routeIntentStatus(new TextEncoder().encode(payload))
const model = (intent: string) => `0:{"ROUTE":["/a",""],"INTENT":"${intent}","_buildId":"1"}\n`
const status = (code: number, rest = '') => `"{\\"status\\":${code}${rest}}"\n`
const textRow = (id: string, text: string) =>
	`${id}:T${new TextEncoder().encode(text).length.toString(16)},${text}`

describe('routeIntentStatus', () => {
	it('reads a not found and a redirect', () => {
		expect(read(`${model('$@7')}7:${status(404)}`)).toBe(404)
		expect(read(`${model('$@7')}7:${status(307, ',\\"location\\":\\"/b\\"')}`)).toBe(307)
	})
	it('is silent without an intent', () => {
		expect(read(model('$undefined'))).toBeUndefined()
		expect(read('0:{}\n')).toBeUndefined()
	})
	it('is silent when the referenced row is undefined, as on every other page', () => {
		expect(read(`${model('$@7')}7:"$undefined"\n`)).toBeUndefined()
	})
	it('finds the row after a text row, which ends in no newline', () => {
		const text = textRow('2', 'é\n7:"x"'.repeat(300))
		expect(read(`${model('$@7')}${text}7:${status(404)}`)).toBe(404)
		expect(read(`${text}${model('$@7')}7:${status(404)}`)).toBe(404)
	})
	it('reads an intent sent as a text row', () => {
		const intent = JSON.stringify({ status: 307, location: '/b'.repeat(600) })
		expect(read(`${model('$@7')}${textRow('7', intent)}`)).toBe(307)
	})
	it('does not take text for the payload', () => {
		const text = textRow('2', '"INTENT":"$@9"\n')
		expect(read(`${text}${model('$undefined')}`)).toBeUndefined()
	})
	it.each([
		['missing', ''],
		['an error', '7:E{"digest":"x"}\n'],
		['not a status', '7:"nope"\n'],
		['cut off', '7:Tfff,{"status":404}'],
	])('says so when the intent row is %s', (_, row) => {
		expect(read(model('$@7') + row)).toBe('unresolved')
	})
})
