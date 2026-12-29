// node run.mjs <workers.dev subdomain>, with PROBE_TOKEN set
const subdomain = process.argv[2]
const headers = { Authorization: `Bearer ${process.env.PROBE_TOKEN}` }
const SAMPLES = 60
const key = Math.random().toString(36).slice(2)

async function get(worker, path) {
	const start = performance.now()
	const response = await fetch(`https://stet-probe-${worker}.${subdomain}.workers.dev${path}`, {
		headers,
	})
	const body = await response.text()
	return { ms: performance.now() - start, response, body }
}

/** A new Worker answers 404 and empty 500s for a while. */
async function ready(worker) {
	for (let good = 0, tries = 0; good < 20; tries++) {
		if (tries > 300) {
			throw new Error(`${worker} does not answer`)
		}
		const { response } = await get(worker, `/page?${key}`)
		good = response.ok ? good + 1 : 0
		await new Promise((resolve) => setTimeout(resolve, response.ok ? 50 : 1000))
	}
}

const at = (sorted, share) => Math.round(sorted[Math.floor(sorted.length * share)])

for (const worker of ['near', 'placed', 'front']) {
	await ready(worker)
	const where = await get(worker, '/where')
	const visitor = where.response.headers.get('cf-ray')?.split('-')[1]
	console.log(`\n${worker}: gateway in ${where.body.slice(0, 5)}, visitor at ${visitor}`)
	for (const path of [`/page?${key}`, '/dynamic']) {
		const states = {}
		const times = []
		let app
		for (let i = 0; i < SAMPLES; i++) {
			const { ms, response } = await get(worker, path)
			const state = response.ok
				? (response.headers.get('Cf-Cache-Status') ?? 'none')
				: response.status
			states[state] = (states[state] ?? 0) + 1
			app = response.headers.get('X-App-Colo') ?? app
			if (response.ok) {
				times.push(ms)
			}
		}
		times.sort((a, b) => a - b)
		console.log(
			path.split('?')[0].padEnd(9),
			`p50 ${at(times, 0.5)} ms, p90 ${at(times, 0.9)} ms, min ${at(times, 0)} ms`,
			JSON.stringify(states),
			app ? `rendered in ${app}` : '',
		)
	}
}
