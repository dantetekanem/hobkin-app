// Only Pi imports this entry. Its extension loader aliases the static import to the running Pi.
import * as sdk from '@earendil-works/pi-coding-agent';
import cacheNotices from './cache-notice.mjs';

export { cacheNoticeExtension } from './cache-notice.mjs';
export default pi => cacheNotices(pi, sdk);
