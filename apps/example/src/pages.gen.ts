// deno-fmt-ignore-file
// biome-ignore-all format: generated types do not need formatting
// prettier-ignore
import type { PathsForPages, GetConfigResponse, SearchCodecsForPages } from 'waku/router';

// prettier-ignore
import type { getConfig as File_Account_getConfig } from './pages/account';
// prettier-ignore
import type { getConfig as File_BrokenId_getConfig } from './pages/broken/[id]';
// prettier-ignore
import type { getConfig as File_Cart_getConfig } from './pages/cart';
// prettier-ignore
import type { getConfig as File_CollectionsId_getConfig } from './pages/collections/[id]';
// prettier-ignore
import type { getConfig as File_Edit_getConfig } from './pages/edit';
// prettier-ignore
import type { getConfig as File_FlakyId_getConfig } from './pages/flaky/[id]';
// prettier-ignore
import type { getConfig as File_Index_getConfig } from './pages/index';
// prettier-ignore
import type { getConfig as File_PinnedId_getConfig } from './pages/pinned/[id]';
// prettier-ignore
import type { getConfig as File_ProductsHandle_getConfig } from './pages/products/[handle]';
// prettier-ignore
import type { getConfig as File_ProductsNew_getConfig } from './pages/products/new';
// prettier-ignore
import type { getConfig as File_Tools_getConfig } from './pages/tools';
// prettier-ignore
import type { getConfig as File_Layout_getConfig } from './pages/_layout';

// prettier-ignore
type Page =
| ({ path: '/account' } & GetConfigResponse<typeof File_Account_getConfig>)
| ({ path: '/broken/[id]' } & GetConfigResponse<typeof File_BrokenId_getConfig>)
| ({ path: '/cart' } & GetConfigResponse<typeof File_Cart_getConfig>)
| ({ path: '/collections/[id]' } & GetConfigResponse<typeof File_CollectionsId_getConfig>)
| ({ path: '/edit' } & GetConfigResponse<typeof File_Edit_getConfig>)
| ({ path: '/flaky/[id]' } & GetConfigResponse<typeof File_FlakyId_getConfig>)
| ({ path: '/' } & GetConfigResponse<typeof File_Index_getConfig>)
| ({ path: '/pinned/[id]' } & GetConfigResponse<typeof File_PinnedId_getConfig>)
| ({ path: '/products/[handle]' } & GetConfigResponse<typeof File_ProductsHandle_getConfig>)
| ({ path: '/products/new' } & GetConfigResponse<typeof File_ProductsNew_getConfig>)
| ({ path: '/tools' } & GetConfigResponse<typeof File_Tools_getConfig>);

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
