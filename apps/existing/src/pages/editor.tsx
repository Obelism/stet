import { save, saveAndShow } from '../actions.ts'

export default function Editor() {
	return (
		<>
			<form action={save.bind(null, '/about')}>
				<button type="submit">Save</button>
			</form>
			<form action={saveAndShow}>
				<input name="path" aria-label="Path" />
				<button type="submit">Save and show</button>
			</form>
		</>
	)
}

export const getConfig = async () => ({ render: 'dynamic' }) as const
