/** The Wrangler lines that create Durable Objects. */
export const exportsLines = (names = ['RateLimiter', 'Revalidator']) =>
	`\t"exports": {\n${names
		.map((name) => `\t\t"${name}": { "type": "durable-object", "storage": "sqlite" },`)
		.join('\n')}\n\t},\n`
