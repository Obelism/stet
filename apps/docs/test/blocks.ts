/** The files of a docs page: its code blocks with a title. */
export const files = (markdown: string) =>
	[...markdown.matchAll(/^```(\w+) title="([^"]+)"\n([\s\S]*?)^```$/gm)].map(
		([, lang, file, code]) => ({ lang: lang!, file: file!, code: code! }),
	)

/** Its shell commands. */
export const commands = (markdown: string) =>
	[...markdown.matchAll(/^```sh\n([\s\S]*?)^```$/gm)].map(([, code]) => code!)
