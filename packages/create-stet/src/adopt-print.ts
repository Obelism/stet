// The plan as text for a terminal.

import { parseJsonc, walk, keyOf, type Parse } from './adopt-source.ts'
import type { Plan, Step } from './adopt-plan.ts'

const SECRET =
	/((?:token|secret|password|api_?key|connectionString)\w*["']?\s*[:=]\s*)(["'`])(?:(?!\2).)+\2/gi

const hide = (line: string) => line.replace(SECRET, '$1$2…$2')

/** The lines of a config that hold values of `vars`. */
function varLines(parse: Parse, code: string) {
	const lines = new Set<number>()
	const root = parseJsonc(parse, code)
	walk(root, (node) => {
		if (node.type === 'Property' && keyOf(node) === 'vars') {
			const line = (at: number) => code.slice(0, at).split('\n').length - 1
			for (let index = line(node.value.start); index <= line(node.value.end); index++) {
				lines.add(index)
			}
		}
	})
	return lines
}

/** Without the values, keys and layout stay. */
const hideValue = (line: string) => line.replace(/(:\s*)("(?:[^"\\]|\\.)*"|[\w.+-]+)/g, '$1"…"')

type Line = { sign: ' ' | '-' | '+'; text: string; old: number; new: number }

function compare(before: string[], after: string[]) {
	// Lengths of the longest common subsequence, from the end
	const common = Array.from({ length: before.length + 1 }, () =>
		Array.from({ length: after.length + 1 }, () => 0),
	)
	for (let i = before.length - 1; i >= 0; i--) {
		for (let j = after.length - 1; j >= 0; j--) {
			common[i]![j] =
				before[i] === after[j]
					? common[i + 1]![j + 1]! + 1
					: Math.max(common[i + 1]![j]!, common[i]![j + 1]!)
		}
	}
	const lines: Line[] = []
	for (let i = 0, j = 0; i < before.length || j < after.length;) {
		if (before[i] === after[j] && i < before.length && j < after.length) {
			lines.push({ sign: ' ', text: before[i]!, old: i++, new: j++ })
		} else if (
			i < before.length &&
			(j === after.length || common[i + 1]![j]! >= common[i]![j + 1]!)
		) {
			lines.push({ sign: '-', text: before[i]!, old: i++, new: j })
		} else {
			lines.push({ sign: '+', text: after[j]!, old: i, new: j++ })
		}
	}
	return lines
}

const split = (code: string) => code.replace(/\r?\n$/, '').split(/\r?\n/)

/** A unified diff with two lines around each change. */
export function diff(step: Extract<Step, { type: 'file' }>, parse?: Parse, context = 2) {
	const before = step.before === undefined ? [] : split(step.before)
	const lines = compare(before, split(step.after))
	if (parse && /(^|\/)wrangler\.jsonc?$/.test(step.path) && step.before !== undefined) {
		const hidden = { old: varLines(parse, step.before), new: varLines(parse, step.after) }
		for (const line of lines) {
			if (line.sign === '+' ? hidden.new.has(line.new) : hidden.old.has(line.old)) {
				line.text = hideValue(line.text)
			}
		}
	}
	if (step.before === undefined) {
		return lines.map(({ text }) => `+${hide(text)}`)
	}
	const shown = lines.map((_, index) =>
		lines.slice(Math.max(0, index - context), index + context + 1).some(({ sign }) => sign !== ' '),
	)
	const output: string[] = []
	lines.forEach((line, index) => {
		if (!shown[index]) {
			return
		}
		if (!shown[index - 1]) {
			let end = index
			while (shown[end]) {
				end++
			}
			const hunk = lines.slice(index, end)
			const count = (other: '-' | '+') => hunk.filter(({ sign }) => sign !== other).length
			output.push(`@@ -${line.old + 1},${count('+')} +${line.new + 1},${count('-')} @@`)
		}
		output.push(`${line.sign}${hide(line.text)}`)
	})
	return output
}

const indent = (text: string, by: string) =>
	text
		.split('\n')
		.map((line) => (line ? by + line : ''))
		.join('\n')

const quote = (argument: string) =>
	/^[\w@./=:-]+$/.test(argument) ? argument : `'${argument.replaceAll("'", "'\\''")}'`

export function format(plan: Plan, parse?: Parse) {
	const out = [...plan.found]
	for (const warning of plan.warnings) {
		out.push('', `WARNING: ${warning}`)
	}
	out.push('', 'Steps')
	plan.steps.forEach((step, index) => {
		out.push('', `${index + 1}. ${step.title}`)
		out.push(...step.details.map((detail) => `   ${detail}`))
		const body =
			step.type === 'run'
				? step.commands.map((command) => command.map(quote).join(' '))
				: diff(step, parse)
		out.push(indent(body.join('\n'), '     '))
	})
	if (plan.notes.length) {
		out.push('', 'For you to look at')
		for (const note of plan.notes) {
			out.push('', `- ${indent(hide(note), '  ').slice(2)}`)
		}
	}
	out.push(
		'',
		"Nothing was changed. This version only shows the plan, it can't apply it yet.",
		'By hand: https://github.com/Obelism/stet/blob/main/docs/existing-app.md',
	)
	return out.join('\n')
}
