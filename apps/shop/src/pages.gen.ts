// deno-fmt-ignore-file
// biome-ignore-all format: generated types do not need formatting
// prettier-ignore
import type { PathsForPages, GetConfigResponse, SearchCodecsForPages } from 'waku/router';

// prettier-ignore
import type { getConfig as File_404_getConfig } from './pages/404';
// prettier-ignore
import type { getConfig as File_Cart_getConfig } from './pages/cart';
// prettier-ignore
import type { getConfig as File_CollectionsHandle_getConfig } from './pages/collections/[handle]';
// prettier-ignore
import type { getConfig as File_CollectionsIndex_getConfig } from './pages/collections/index';
// prettier-ignore
import type { getConfig as File_Index_getConfig } from './pages/index';
// prettier-ignore
import type { getConfig as File_ProductsHandle_getConfig } from './pages/products/[handle]';
// prettier-ignore
import type { getConfig as File_Layout_getConfig } from './pages/_layout';

// prettier-ignore
type Page =
| ({ path: '/404' } & GetConfigResponse<typeof File_404_getConfig>)
| ({ path: '/cart' } & GetConfigResponse<typeof File_Cart_getConfig>)
| ({ path: '/collections/[handle]' } & GetConfigResponse<typeof File_CollectionsHandle_getConfig>)
| ({ path: '/collections' } & GetConfigResponse<typeof File_CollectionsIndex_getConfig>)
| ({ path: '/' } & GetConfigResponse<typeof File_Index_getConfig>)
| ({ path: '/products/[handle]' } & GetConfigResponse<typeof File_ProductsHandle_getConfig>);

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
