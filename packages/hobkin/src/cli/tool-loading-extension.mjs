// Only Pi imports this entry. Its extension loader aliases the static import to the running Pi.
import * as sdk from '@earendil-works/pi-coding-agent';
import { createToolLoading as createLoading } from './tool-loading.mjs';

export { MORE_TOOLS, toolLoadingExtension } from './tool-loading.mjs';
export const createToolLoading = () => createLoading(sdk);
export default pi => createToolLoading().extension(pi);
