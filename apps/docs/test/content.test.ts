import { env } from 'cloudflare:workers'
import { afterEach, expect, it, vi } from 'vitest'
import { content } from '../src/cms/content.ts'
import { fixtureReader } from '../src/cms/fixture.ts'
import { codeKey } from '../src/cms/views.ts'

afterEach(() => vi.unstubAllGlobals())

it('reads the landing page as a draft, with its code highlighted for the canvas', async () => {
	env.CONTENT_SPACE_ID = 'space_a'
	env.CONTENT_ENVIRONMENT = 'develop'
	const entry = await fixtureReader.page('home')
	vi.stubGlobal('fetch', async () => Response.json({ entry }))
	const shown = await content(`cms_token=cms_v_${'a1'.repeat(20)}`).home()
	const layout = entry!.fields.layout as { samples?: { code: string }[] }[]
	const source = layout.flatMap((block) => block.samples ?? [])[0]!.code
	expect(shown!.live!.code[codeKey(source, 'ts title="src/data/index.ts"')]).toContain(
		'<figure class="code">',
	)
})
