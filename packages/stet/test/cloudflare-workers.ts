export const env: Record<string, unknown> = {}
export const exports: Record<string, unknown> = {}
export const cache = {}
export const waitUntil = () => {}
export class DurableObject {
	constructor(
		readonly ctx?: unknown,
		readonly env?: unknown,
	) {}
}
export class WorkerEntrypoint {}
