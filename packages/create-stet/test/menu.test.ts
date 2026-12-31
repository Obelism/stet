import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { select, SETUPS } from '../src/menu.ts'

const UP = '\x1b[A'
const DOWN = '\x1b[B'

function open(columns?: number) {
	const setRawMode = vi.fn()
	const input = Object.assign(new PassThrough(), { setRawMode })
	let written = ''
	const output = Object.assign(new PassThrough(), { columns })
	output.on('data', (chunk) => (written += chunk))
	const choice = select('Which Cloudflare setup?', SETUPS, input, output)
	const press = (...keys: string[]) => {
		for (const key of keys) {
			input.write(key)
		}
		return choice
	}
	const restored = () => {
		expect(setRawMode.mock.calls).toEqual([[true], [false]])
		expect(written.endsWith('\x1b[?25h')).toBe(true)
		expect(input.isPaused()).toBe(true)
		expect(input.listenerCount('keypress')).toBe(0)
		expect(process.listenerCount('SIGTERM')).toBe(0)
	}
	return { input, press, restored, written: () => written }
}

describe('the menu', () => {
	it('shows both setups, the default selected', async () => {
		const { press, written } = open()
		await press('\r')
		expect(written()).toContain('Which Cloudflare setup?\n')
		expect(written()).toContain(
			'❯ Wrangler                       wrangler.jsonc, plugin v1 (recommended)\n',
		)
		expect(written()).toContain(
			'  Cloudflare CLI (experimental)  cloudflare.config.ts, plugin v2\n',
		)
	})

	it.each([
		['Enter', ['\r'], 1],
		['down', [DOWN, '\r'], 2],
		['j', ['j', '\r'], 2],
		['down and up', [DOWN, UP, '\r'], 1],
		['j and k', ['j', 'k', '\r'], 1],
		['up, round to the last', [UP, '\r'], 2],
		['down, round to the first', [DOWN, DOWN, '\r'], 1],
		['other keys', ['x', '.', ' ', '\r'], 1],
	])('takes %s', async (_, keys, value) => {
		const { press, restored } = open()
		await expect(press(...keys)).resolves.toBe(value)
		restored()
	})

	it.each([
		['Ctrl+C', '\x03'],
		['Ctrl+D', '\x04'],
		['Escape', '\x1b'],
	])('is aborted by %s', async (_, key) => {
		const { press, restored } = open()
		await expect(press(DOWN, key)).resolves.toBeUndefined()
		restored()
	})

	it('is aborted when the input ends', async () => {
		const { input, press, restored } = open()
		input.end()
		await expect(press()).resolves.toBeUndefined()
		restored()
	})

	it('cuts its lines to the terminal, so it can draw over them', async () => {
		const { press, written } = open(20)
		await press('\r')
		expect(written()).toContain('❯ Wrangler         \n')
		expect(written()).not.toContain('recommended')
	})
})
