'use client'

import { useEffect, useState } from 'react'

/** The buttons are in HTML made at build: one listener serves them all. */
export function CopyButtons() {
	const [message, setMessage] = useState('')
	useEffect(() => {
		let timer: ReturnType<typeof setTimeout>
		const copy = async (event: MouseEvent) => {
			const button = (event.target as Element).closest<HTMLButtonElement>('button[data-copy]')
			const code = button?.closest('figure')?.querySelector('code')
			if (!button || !code) {
				return
			}
			let result = 'Copied'
			try {
				await navigator.clipboard.writeText(code.textContent ?? '')
			} catch {
				result = 'Failed'
			}
			button.textContent = result
			setMessage(result)
			clearTimeout(timer)
			timer = setTimeout(() => {
				for (const each of document.querySelectorAll('button[data-copy]')) {
					each.textContent = 'Copy'
				}
				setMessage('')
			}, 2000)
		}
		document.addEventListener('click', copy)
		return () => document.removeEventListener('click', copy)
	}, [])
	return (
		<p className="visually-hidden" role="status">
			{message}
		</p>
	)
}
