import { ContentApiError } from '@obelism/content'
import { expect, it, vi } from 'vitest'
import { orPublished, previewToken } from '../src/cms/preview.ts'

const TOKEN = `cms_v_${'a1'.repeat(20)}`

it('reads a token only from the request, in the shape of one that reads drafts', () => {
	const read = (query: string) => previewToken(new URLSearchParams(query))
	expect(read(`cms_token=${TOKEN}`)).toBe(TOKEN)
	expect(read('cms_token=cms_v_a')).toBeNull()
	expect(read('cms_preview=1&cms_entry=entry_a')).toBeNull()
})

it('shows what is published when the token is refused, and only then', async () => {
	vi.spyOn(console, 'warn').mockImplementation(() => {})
	const fail = (status: number) => () => Promise.reject(new ContentApiError(status, 'u', {}))
	const published = async () => 'published'
	expect(await orPublished(fail(401), published)).toBe('published')
	await expect(orPublished(fail(500), published)).rejects.toThrow()
})
