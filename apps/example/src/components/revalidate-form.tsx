'use client'

import { useActionState } from 'react'
import { revalidateProduct } from '../actions.ts'

export function RevalidateForm() {
	const [result, action, pending] = useActionState(revalidateProduct, '')
	return (
		<form action={action}>
			<input name="token" type="password" aria-label="Token" />
			<input name="handle" aria-label="Product handle" />
			<button type="submit" disabled={pending}>
				Revalidate
			</button>
			<p data-testid="result">{result}</p>
		</form>
	)
}
