import { defineStet } from '@obelism/stet'
import { onRequest } from './gateway.ts'
import { images } from './lib/images.ts'
import { pages } from './page-cache.ts'

// Shopify has answered old and new in turn for some 30 seconds after a change
export default defineStet({ pages, onRequest, images, settle: 120, debugDataReads: true })
