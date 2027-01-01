import { saveProduct } from '../actions.ts'

export default function EditPage() {
	return (
		<>
			<h1>Edit</h1>
			<form action={saveProduct}>
				<input name="token" type="password" aria-label="Token" />
				<input name="handle" aria-label="Product handle" />
				<button type="submit">Save</button>
			</form>
		</>
	)
}

export const getConfig = async () => ({ render: 'dynamic' }) as const
