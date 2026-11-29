import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

/** Query the same owner's current view as the window. Never accept a proof from a file or forward worker input. */
export async function ownerReadiness(home, slug) {
  let address;
  try { address = JSON.parse(await readFile(join(home, 'client', 'host.json'), 'utf8')); } catch { return null; }
  if (!Number.isInteger(address?.port) || address.port < 1 || address.port > 65535 || typeof address.token !== 'string' || !address.token) return null;
  const url = new URL(`ws://127.0.0.1:${address.port}`);
  url.searchParams.set('token', address.token);
  return new Promise(resolve => {
    const socket = new WebSocket(url, { headers: { origin: 'tauri://localhost' } });
    const finish = value => {
      clearTimeout(timer);
      resolve(value);
      socket.close();
    };
    const timer = setTimeout(() => finish(null), 3000);
    socket.onopen = () => socket.send(JSON.stringify({ type: 'command', id: 'readiness', name: 'work.yolo.read', args: { slug } }));
    socket.onmessage = ({ data }) => {
      let message;
      try { message = JSON.parse(data); } catch { return; }
      if (message.type === 'result' && message.id === 'readiness') finish(message.ok && typeof message.value?.ready === 'boolean' ? message.value : null);
    };
    socket.onerror = () => finish(null);
    socket.onclose = () => { clearTimeout(timer); resolve(null); };
  });
}
