import { RevalidateForm } from '../components/revalidate-form.tsx'

export default function ToolsPage() {
	return (
		<>
			<h1>Tools</h1>
			<RevalidateForm />
		</>
	)
}

export const getConfig = async () => ({ render: 'dynamic' }) as const
