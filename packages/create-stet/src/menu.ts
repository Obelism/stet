import { emitKeypressEvents, type Key } from 'node:readline'
import type { CloudflarePlugin } from './scaffold.ts'

type Choice<Value> = { value: Value; label: string; hint: string }
type Input = NodeJS.ReadableStream & { setRawMode: (raw: boolean) => unknown }
type Output = NodeJS.WritableStream & { columns?: number }

export const SETUPS: Choice<CloudflarePlugin>[] = [
	{ value: 1, label: 'Wrangler', hint: 'wrangler.jsonc, plugin v1 (recommended)' },
	{ value: 2, label: 'Cloudflare CLI (experimental)', hint: 'cloudflare.config.ts, plugin v2' },
]

const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const
const HIDE_CURSOR = '\x1b[?25l'
const SHOW_CURSOR = '\x1b[?25h'

/** An arrow-key menu on a terminal, the first choice selected. `undefined` when aborted. */
export function select<Value>(
	question: string,
	choices: Choice<Value>[],
	input: Input,
	output: Output,
) {
	const width = Math.max(...choices.map(({ label }) => label.length))
	let selected = 0
	const draw = () => {
		for (const [index, { label, hint }] of choices.entries()) {
			const line = `${index === selected ? '❯' : ' '} ${label.padEnd(width)}  ${hint}`
			// Cut off: the next draw would not get back over a wrapped line
			output.write(`\x1b[2K${line.slice(0, (output.columns || 80) - 1)}\n`)
		}
	}

	return new Promise<Value | undefined>((resolve) => {
		const finish = (value?: Value) => {
			restore()
			resolve(value)
		}
		const onEnd = () => finish()
		const onSignal = (signal: NodeJS.Signals) => {
			restore()
			process.kill(process.pid, signal)
		}
		const onKey = (_: unknown, key?: Key) => {
			if (key?.name === 'escape' || (key?.ctrl && (key.name === 'c' || key.name === 'd'))) {
				finish()
			} else if (key?.name === 'return' || key?.name === 'enter') {
				finish(choices[selected]!.value)
			} else {
				const up = key?.name === 'up' || key?.name === 'k'
				if (up || key?.name === 'down' || key?.name === 'j') {
					selected = (selected + (up ? choices.length - 1 : 1)) % choices.length
					output.write(`\x1b[${choices.length}A`)
					draw()
				}
			}
		}
		const restore = () => {
			input.removeListener('keypress', onKey)
			input.removeListener('end', onEnd)
			for (const signal of SIGNALS) {
				process.removeListener(signal, onSignal)
			}
			input.setRawMode(false)
			input.pause()
			output.write(SHOW_CURSOR)
		}

		emitKeypressEvents(input)
		input.setRawMode(true)
		input.on('keypress', onKey)
		input.on('end', onEnd)
		for (const signal of SIGNALS) {
			process.on(signal, onSignal)
		}
		output.write(`${HIDE_CURSOR}${question}\n`)
		draw()
		input.resume()
	})
}
