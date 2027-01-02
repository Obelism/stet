# {{name}}

A [Stet](https://www.obelism.studio/open-source/stet) app: Waku on Cloudflare Workers, set up for the Cloudflare
CLI, `cf`. This setup is experimental: it uses version 2 of the Cloudflare Vite plugin, and Waku
itself supports only version 1.

| Command           | What                                                                |
| ----------------- | ------------------------------------------------------------------- |
| `npm run dev`     | Develop                                                             |
| `npm run preview` | Build and run in the local Workers runtime. Nothing is cached there |
| `npm run deploy`  | Build and publish                                                   |

Log in once with `npx cf auth login`. After a build,
`.cloudflare/output/v1/workers/default/worker.config.json` has what gets deployed, with what Stet
adds to `cloudflare.config.ts`.
