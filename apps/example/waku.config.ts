import react from '@vitejs/plugin-react'
import { stet } from '@obelism/stet/vite'
import { defineConfig } from 'waku/config'

export default defineConfig({
	vite: stet({
		plugins: [react()],
		devWorkers: ['../source/wrangler.jsonc'],
	}),
})
