// The plan as text for a terminal.

import type { Plan, Step } from './adopt-plan.ts'
import { redact, type Parse } from './adopt-source.ts'

/** What a terminal would act on, and passwords in addresses. */
const clean = (line: string) =>
	line.replace(/[^\P{Cc}\t]|[\p{Cf}\p{Zl}\p{Zp}]/gu, '').replace(/\/\/[^/\s@'"]+@/g, '//…@')

type Line = { sign: ' ' | '-' | '+'; old: number; new: number }

/**
 * Myers' diff, whose memory grows with the number of changes and not with the
 * length of the files.
 */
export function compare(before: string[], after: string[]) {
	const trace: Map<number, number>[] = []
	const reach = new Map([[1, 0]])
	const down = (at: Map<number, number>, k: number, d: number) =>
		k === -d || (k !== d && at.get(k - 1)! < at.get(k + 1)!)
	search: for (let d = 0; ; d++) {
		trace.push(new Map(reach))
		for (let k = -d; k <= d; k += 2) {
			let x = down(reach, k, d) ? reach.get(k + 1)! : reach.get(k - 1)! + 1
			while (x < before.length && x - k < after.length && before[x] === after[x - k]) {
				x++
			}
			reach.set(k, x)
			if (x >= before.length && x - k >= after.length) {
				break search
			}
		}
	}
	const lines: Line[] = []
	let x = before.length
	let y = after.length
	for (let d = trace.length - 1; d >= 0; d--) {
		const at = trace[d]!
		const added = down(at, x - y, d)
		const from = added ? x - y + 1 : x - y - 1
		const fromX = at.get(from)!
		while (x > fromX && y > fromX - from) {
			lines.push({ sign: ' ', old: --x, new: --y })
		}
		if (d) {
			lines.push(added ? { sign: '+', old: x, new: --y } : { sign: '-', old: --x, new: y })
		}
	}
	return lines.reverse()
}

const split = (code: string) =>
	code
		.replace(/^\uFEFF/, '')
		.replace(/\r?\n$/, '')
		.split(/\r?\n/)

/** A unified diff with two lines around each change. Values of the app are `…`. */
export function diff(step: Extract<Step, { type: 'file' }>, parse: Parse, context = 2) {
	const after = split(step.after)
	// A new file is all adopt's own
	if (step.before === undefined) {
		return after.map((line) => `+${line}`)
	}
	const before = split(step.before)
	const lines = compare(before, after)
	const shown = [step.before, step.after].map((code) => {
		const safe = redact(parse, step.path, code.replace(/^\uFEFF/, ''))
		return safe === undefined ? undefined : split(safe)
	})
	// Lines added to a .gitignore are adopt's own. Of other files nothing is shown
	// that could not be read
	const ours = step.path === '.gitignore'
	const text = (line: Line) =>
		line.sign === '+'
			? (shown[1]?.[line.new] ?? (ours ? after[line.new]! : '…'))
			: (shown[0]?.[line.old] ?? '…')

	const near = lines.map((_, index) =>
		lines.slice(Math.max(0, index - context), index + context + 1).some(({ sign }) => sign !== ' '),
	)
	const output: string[] = []
	lines.forEach((line, index) => {
		if (!near[index]) {
			return
		}
		if (!near[index - 1]) {
			let end = index
			while (near[end]) {
				end++
			}
			const hunk = lines.slice(index, end)
			const count = (other: '-' | '+') => hunk.filter(({ sign }) => sign !== other).length
			output.push(`@@ -${line.old + 1},${count('+')} +${line.new + 1},${count('-')} @@`)
		}
		output.push(`${line.sign}${text(line)}`)
	})
	return output
}

const quote = (argument: string) =>
	/^[\w@./=:-]+$/.test(argument) ? argument : `'${argument.replaceAll("'", "'\\''")}'`

export const formatReasons = (reasons: string[]) =>
	reasons.map((reason) => `- ${clean(reason)}`).join('\n')

export function format(plan: Plan, parse: Parse) {
	const out: string[] = []
	/** Every line of the output goes through here. */
	const print = (text = '', indent = '') => out.push(text && indent + clean(text))

	plan.found.forEach((line) => print(line))
	for (const warning of plan.warnings) {
		print()
		print(`WARNING: ${warning}`)
	}
	print()
	print('Steps')
	plan.steps.forEach((step, index) => {
		print()
		print(`${index + 1}. ${step.title}`)
		step.details.forEach((detail) => print(detail, '   '))
		const body =
			step.type === 'run'
				? step.commands.map((command) => command.map(quote).join(' '))
				: diff(step, parse)
		body.forEach((line) => print(line, '     '))
	})
	if (plan.notes.length) {
		print()
		print('For you to look at')
		for (const { text, block } of plan.notes) {
			print()
			print(`- ${text}`)
			block?.split('\n').forEach((line) => print(line, '    '))
		}
	}
	print()
	print("Nothing was changed. This version only shows the plan, it can't apply it yet.")
	print('By hand: https://github.com/Obelism/stet/blob/main/docs/existing-app.md')
	return out.join('\n')
}
