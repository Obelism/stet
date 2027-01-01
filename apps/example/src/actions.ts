'use server'

import { revalidateTags, updateTags } from '@obelism/stet'
import { requestRedirect } from 'waku/router/server'
import { isAdminToken } from './admin.ts'

export async function revalidateProduct(_state: string, form: FormData) {
	// An action is a public endpoint, whatever page it is rendered on
	if (!(await isAdminToken(String(form.get('token'))))) {
		return 'Unauthorized'
	}
	await revalidateTags([`product:${String(form.get('handle'))}`])
	return 'Queued'
}

/** For a product that was just saved in the source. */
export async function saveProduct(form: FormData) {
	if (!(await isAdminToken(String(form.get('token'))))) {
		return
	}
	const handle = String(form.get('handle'))
	await updateTags([`product:${handle}`])
	requestRedirect(`/products/${handle}`)
}
