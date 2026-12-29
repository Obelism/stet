'use client'

import { useEffect, useState } from 'react'

/** Per visitor, so fetched by the browser and never part of the cached page. */
export function Visitor() {
	const [visitor, setVisitor] = useState('…')
	useEffect(() => {
		void fetch('/api/visitor')
			.then(async (response) => {
				if (!response.ok) {
					throw new Error(`visitor: ${response.status}`)
				}
				const body = (await response.json()) as { visitor: string | null }
				setVisitor(body.visitor ?? 'new')
			})
			.catch(() => setVisitor('unknown'))
	}, [])
	return <p data-testid="visitor">Visitor: {visitor}</p>
}
