// The Worker of an app without one of its own. Data comes first: what it defines
// has to be registered before anything else runs.
import 'virtual:stet/data'
import options from 'virtual:stet/options'
import waku from 'virtual:vite-rsc-waku/server-entry'
import { createWorker } from './worker.ts'

export { Data, RateLimiter, Revalidator } from './worker.ts'

const worker = createWorker({ ...options, waku })

export const App = worker.App
export const Images = worker.Images
export default worker.handler
