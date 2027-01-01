'use client'

import { Fragment, useState, type ReactNode } from 'react'

/** Around the lazy slice: Waku fetches it again when it mounts anew, so a new key does. */
export function Cart({ children }: { children: ReactNode }) {
	const [version, setVersion] = useState(0)
	const [adding, setAdding] = useState(false)
	const add = async () => {
		setAdding(true)
		try {
			const response = await fetch('/api/cart', { method: 'POST' })
			if (response.ok) {
				setVersion((current) => current + 1)
			}
		} finally {
			setAdding(false)
		}
	}
	return (
		<>
			<Fragment key={version}>{children}</Fragment>
			<button type="button" data-testid="add-to-cart" disabled={adding} onClick={() => void add()}>
				Add to cart
			</button>
		</>
	)
}
