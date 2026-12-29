// deno-fmt-ignore-file
// biome-ignore-all format: generated types do not need formatting
// prettier-ignore
import type { PathsForPages, GetConfigResponse, SearchCodecsForPages } from 'waku/router';

// prettier-ignore
import type { getConfig as File_Slugs_getConfig } from './pages/[...slugs]';
// prettier-ignore
import type { getConfig as File_Dashboard_getConfig } from './pages/dashboard';
// prettier-ignore
import type { getConfig as File_Legal_getConfig } from './pages/legal';
// prettier-ignore
import type { getConfig as File_Layout_getConfig } from './pages/_layout';

// prettier-ignore
type Page =
| ({ path: '/[...slugs]' } & GetConfigResponse<typeof File_Slugs_getConfig>)
| ({ path: '/dashboard' } & GetConfigResponse<typeof File_Dashboard_getConfig>)
| ({ path: '/legal' } & GetConfigResponse<typeof File_Legal_getConfig>);

// prettier-ignore
type Layout =
| ({ path: '/' } & Awaited<ReturnType<typeof File_Layout_getConfig>>);

// prettier-ignore
declare module 'waku/router' {
  interface RouteConfig {
    paths: PathsForPages<Page>;
  }
  interface CreatePagesConfig {
    pages: Page;
    layouts: Layout;
  }
  interface SearchCodecsConfig extends SearchCodecsForPages<Page> {}
}
