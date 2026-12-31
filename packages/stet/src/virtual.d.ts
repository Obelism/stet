// Made by the `stet()` Vite plugin, from the app's pages
declare module 'virtual:stet/pages' {
	export const isStatic: boolean
	export const files: string[]
	export const srcDir: string
	export const declared: Record<string, import('./routes.ts').PagePolicy>
}
declare module 'virtual:stet/waku-adapter' {
	const adapter: typeof import('waku/adapters/cloudflare').default
	export default adapter
}
declare module 'virtual:stet/build-enhancers' {
	const enhancers: string[] | undefined
	export default enhancers
}
declare module 'virtual:stet/data' {}
declare module 'virtual:stet/options' {
	const options: import('./define-stet.ts').StetOptions
	export default options
}
declare module 'virtual:vite-rsc-waku/server-entry' {
	const waku: { fetch: (request: Request, env?: unknown) => Response | Promise<Response> }
	export default waku
}
