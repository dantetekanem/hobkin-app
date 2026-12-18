import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

export const MAX_UI_SETTINGS_BYTES = 1024 * 1024;
export const uiSettingsVersion = bytes => createHash('sha256').update(bytes).digest('hex');
const record = value => !!value && typeof value === 'object' && !Array.isArray(value);

/** Raw fixed-file read for the host's CAS and CLI's bounded typed projection. Never expose raw values directly. */
export function readUiSettingsFile(root) {
  if (!isAbsolute(root)) throw Error('An admitted absolute data root is required.');
  const absent = { version: 'missing', values: null }
  let fd
  try {
    if (!lstatSync(root).isDirectory()) throw new Error('Data root must be a regular directory.')
    if (!lstatSync(join(root, 'ui-settings.json')).isFile()) throw new Error('UI settings must be a regular file.')
    fd = openSync(join(root, 'ui-settings.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    if (error.code === 'ENOENT') return absent
    throw error
  }
  try {
    const stat = fstatSync(fd)
    // Editors may create an ordinary 0644 file. Do not accept writes by another user; our own saves always use 0600.
    if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid?.() || (stat.mode & 0o022) !== 0) {
      throw new Error('UI settings must be an owned regular file without group or world write permission.')
    }
    if (stat.size > MAX_UI_SETTINGS_BYTES) throw new Error('UI settings file is too large.')
    const limit = MAX_UI_SETTINGS_BYTES + 1
    let bytes = Buffer.allocUnsafe(Math.min(Math.max(stat.size + 1, 4096), limit))
    let size = 0
    while (size < limit) {
      if (size === bytes.length) {
        const grown = Buffer.allocUnsafe(Math.min(bytes.length * 2, limit))
        bytes.copy(grown, 0, 0, size)
        bytes = grown
      }
      const count = readSync(fd, bytes, size, bytes.length - size, null)
      if (!count) break
      size += count
    }
    if (size > MAX_UI_SETTINGS_BYTES) throw new Error('UI settings file is too large.')
    const content = bytes.subarray(0, size)
    let values
    try { values = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(content)) }
    catch { throw new Error('UI settings must be valid UTF-8 JSON.') }
    if (!record(values)) throw new Error('UI settings must be a JSON object.')
    return { version: uiSettingsVersion(content), values }
  } finally { closeSync(fd) }
}
