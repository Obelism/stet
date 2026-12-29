import { expect, it, vi } from 'vitest'
import { GET } from '../src/pages/_api/llms-full.txt.ts'

const renderer = vi.hoisted(() => ({ renderMarkdown: vi.fn(), renderCode: vi.fn(() => '') }))
vi.mock('../src/cms/markdown.ts', () => renderer)

it('writes the docs out without rendering them', async () => {
	expect(await (await GET()).text()).toContain('# Pages\n')
	expect(renderer.renderMarkdown).not.toHaveBeenCalled()
})
