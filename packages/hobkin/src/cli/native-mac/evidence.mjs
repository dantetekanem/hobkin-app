import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

export const digest = bytes => createHash('sha256').update(bytes).digest('hex');
export const maxReturn = 64 * 1024 * 1024;
export function media(name, bytes) {
  if (typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,95}\.(png|webm|mp4)$/.test(name)) return false;
  if (name.endsWith('.png')) return bytes.length >= 45 && bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
    && bytes.toString('ascii', 12, 16) === 'IHDR' && bytes.toString('ascii', bytes.length - 8, bytes.length - 4) === 'IEND';
  if (name.endsWith('.mp4')) return bytes.length > 32 && bytes.toString('ascii', 4, 8) === 'ftyp';
  return bytes.length > 32 && bytes.subarray(0, 4).toString('hex') === '1a45dfa3' && bytes.subarray(0, 128).includes('webm');
}
export function privateDirectory(path) {
  const s = lstatSync(path);
  if (!s.isDirectory() || s.uid !== process.getuid() || (s.mode & 0o077) || realpathSync(path) !== path) throw Error('Unsafe Mac workspace.');
}
export function readRegular(path, limit) {
  const fd = openSync(path, constants.O_NOFOLLOW | constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const s = fstatSync(fd);
    if (!s.isFile() || s.nlink !== 1 || s.uid !== process.getuid() || s.size > limit || realpathSync(path) !== path) throw Error('Unsafe Mac result file.');
    const data = Buffer.alloc(s.size);
    let offset = 0;
    while (offset < s.size) {
      const n = readSync(fd, data, offset, s.size - offset);
      if (!n) throw Error('Truncated Mac result.');
      offset += n;
    }
    if (fstatSync(fd).size !== s.size) throw Error('Mac result changed.');
    return data;
  } finally { closeSync(fd); }
}
export function collectEvidence(folder) {
  privateDirectory(folder);
  const names = readdirSync(folder).sort();
  if (names.length > 64) throw Error('Too many evidence files.');
  let remaining = maxReturn;
  return names.map(name => {
    const bytes = readRegular(join(folder, name), remaining);
    if (!media(name, bytes)) throw Error('Invalid evidence.');
    remaining -= bytes.length;
    return { name, data: bytes.toString('base64'), sha256: digest(bytes) };
  });
}
