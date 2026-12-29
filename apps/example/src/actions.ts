'use server'

import { revalidateTags } from '@obelism/stet'
import { isAdminToken } from './admin.ts'

export async function revalidateProduct(_state: string, form: FormData) {
	// An action is a public endpoint, whatever page it is rendered on
	if (!(await isAdminToken(String(form.get('token'))))) {
		return 'Unauthorized'
	}
	await revalidateTags([`product:${String(form.get('handle'))}`])
	return 'Queued'
}
