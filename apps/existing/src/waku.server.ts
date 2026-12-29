import adapter from 'waku/adapters/default'
import { fsRouter } from 'waku/router/server'
import { middleware } from './middleware.ts'

const pages = import.meta.glob('./pages/**/*.{tsx,ts}')

export default adapter(
	fsRouter(Object.fromEntries(Object.entries(pages).map(([file, page]) => [file.slice(2), page]))),
	{ middlewareFns: [() => middleware] },
)
