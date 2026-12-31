import { beforeEach, describe, expect, it, vi } from 'vitest'
import { stet } from '../src/vite.ts'

const cloudflare = vi.fn<(options: object) => never[]>(() => [])
vi.mock('../src/cloudflare-module.ts', () => ({
	cloudflare: (options: object) => cloudflare(options),
}))

beforeEach(() => cloudflare.mockClear())

describe('remoteBindings', () => {
	it.each([true, false])('passes %s to the Cloudflare plugin', (remoteBindings) => {
		stet({ remoteBindings })
		expect(cloudflare).toHaveBeenCalledWith(expect.objectContaining({ remoteBindings }))
	})

	it('is not passed when left out', () => {
		stet()
		expect(cloudflare.mock.calls[0]![0]).not.toHaveProperty('remoteBindings')
	})
})
