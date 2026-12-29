const { PROBE_URL, PROBE_TOKEN } = process.env
if (!PROBE_URL || !PROBE_TOKEN) {
	throw new Error('Set PROBE_URL and PROBE_TOKEN')
}

export const request = (path) =>
	fetch(`${PROBE_URL}${path}`, { headers: { Authorization: `Bearer ${PROBE_TOKEN}` } })
