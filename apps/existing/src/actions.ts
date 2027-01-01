'use server'

import { updateTags } from '@obelism/stet'
import { requestRedirect, requestRefresh } from 'waku/router/server'

// A real app checks who may save
export async function save(path: string) {
	await updateTags([`page:${path}`])
	requestRefresh()
}

export async function saveAndShow(form: FormData) {
	await updateTags([`page:${String(form.get('path'))}`])
	requestRedirect('/about')
}
