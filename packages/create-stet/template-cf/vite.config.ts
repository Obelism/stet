import { cloudflare } from '@cloudflare/vite-plugin'

// Only for `vite preview`: Waku reads no Vite config
export default { plugins: [cloudflare({ inspectorPort: false })] }
