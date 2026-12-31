// Only Pi imports this entry. Its extension loader aliases the static import to the running Pi.
import * as sdk from '@earendil-works/pi-coding-agent';
import hobkin from './hobkin-bridge.mjs';

export { HOBKIN_BRIDGE_TOOLS } from './hobkin-bridge.mjs';
export default pi => hobkin(pi, sdk);
