import { fileURLToPath } from 'node:url'
import babel from '@rolldown/plugin-babel'
import react, { reactCompilerPreset } from '@vitejs/plugin-react'
import { stet } from '@obelism/stet/vite'
import { defineConfig } from 'waku/config'

export default defineConfig({
	vite: {
		...stet({
			plugins: [react(), babel({ presets: [reactCompilerPreset()] })],
			// As in `globals.css`
			cssLayers: ['reset', 'ui'],
		}),
		resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
	},
})
