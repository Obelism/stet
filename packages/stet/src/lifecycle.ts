/** The Wrangler lines that create Durable Objects. */
export const exportsLines = (names = ['RateLimiter', 'Revalidator']) =>
	`\t"exports": {\n${names
		.map((name) => `\t\t"${name}": { "type": "durable-object", "storage": "sqlite" },`)
		.join('\n')}\n\t},\n`

/** The same in `cloudflare.config.ts`, inside `worker`. */
export const workerExportsLines = (names = ['RateLimiter', 'Revalidator']) =>
	`\texports: {\n${names
		.map((name) => `\t\t${name}: { type: 'durable-object', storage: 'sqlite' },`)
		.join('\n')}\n\t},\n`
