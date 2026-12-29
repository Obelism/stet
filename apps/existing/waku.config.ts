import { stet } from '@obelism/stet/vite'
import { defineConfig } from 'waku/config'

export default defineConfig({
	// The AI binding would otherwise need a login to build
	vite: stet({ remoteBindings: false }),
})
