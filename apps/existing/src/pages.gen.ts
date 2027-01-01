// deno-fmt-ignore-file
// biome-ignore-all format: generated types do not need formatting
// prettier-ignore
import type { PathsForPages, GetConfigResponse, SearchCodecsForPages } from 'waku/router';

// prettier-ignore
import type { getConfig as File_Slugs_getConfig } from './pages/[...slugs]';
// prettier-ignore
import type { getConfig as File_Dashboard_getConfig } from './pages/dashboard';
// prettier-ignore
import type { getConfig as File_Editor_getConfig } from './pages/editor';
// prettier-ignore
import type { getConfig as File_Legal_getConfig } from './pages/legal';
// prettier-ignore
import type { getConfig as File_ShelfRest_getConfig } from './pages/shelf/[...rest]';
// prettier-ignore
import type { getConfig as File_ShelfItem_getConfig } from './pages/shelf/[item]';
// prettier-ignore
import type { getConfig as File_ShelfBoxSize_getConfig } from './pages/shelf/box-[size]';
// prettier-ignore
import type { getConfig as File_ShelfSale_getConfig } from './pages/shelf/sale';
// prettier-ignore
import type { getConfig as File_Layout_getConfig } from './pages/_layout';

// prettier-ignore
type Page =
| ({ path: '/[...slugs]' } & GetConfigResponse<typeof File_Slugs_getConfig>)
| ({ path: '/dashboard' } & GetConfigResponse<typeof File_Dashboard_getConfig>)
| ({ path: '/editor' } & GetConfigResponse<typeof File_Editor_getConfig>)
| ({ path: '/legal' } & GetConfigResponse<typeof File_Legal_getConfig>)
| ({ path: '/shelf/[...rest]' } & GetConfigResponse<typeof File_ShelfRest_getConfig>)
| ({ path: '/shelf/[item]' } & GetConfigResponse<typeof File_ShelfItem_getConfig>)
| ({ path: '/shelf/box-[size]' } & GetConfigResponse<typeof File_ShelfBoxSize_getConfig>)
| ({ path: '/shelf/sale' } & GetConfigResponse<typeof File_ShelfSale_getConfig>);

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
