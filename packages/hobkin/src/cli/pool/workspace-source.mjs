import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { JOB_ID, MOST_SOURCE_BYTES, SHA256, TEST_CHAT, WORKSPACE_CHAT, sha256, validWorkspaceName } from './protocol.mjs';
import { JOB_FILES, jobFolder } from './worker-home.mjs';

// Never open the old checkout or session. The accepted seed record binds the original transport digest to a project,
// revision and pairing. The very bytes checked here, not a later read of the path, go into the new job's private spool.
function originalBytes(home, seed) {
  let fd;
  try {
    const folder = jobFolder(realpathSync(home), seed.id);
    if (realpathSync(folder) !== folder) return null;
    fd = openSync(join(folder, JOB_FILES.source), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || !stat.size || stat.size > MOST_SOURCE_BYTES) return null;
    const bytes = Buffer.allocUnsafe(stat.size);
    for (let offset = 0; offset < bytes.length;) {
      const read = readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (!read) return null;
      offset += read;
    }
    return sha256(bytes) === seed.sourceDigest ? bytes : null;
  } catch { return null; } finally { if (fd !== undefined) closeSync(fd); }
}

export function retainedWorkspace(home, jobs, coordinator, workerId, { projectId, revision, workspaceName }) {
  for (const seed of Object.values(jobs).reverse()) {
    if (seed.state !== 'finished' || seed.coordinator !== coordinator.id || seed.pairingId !== coordinator.pairingId || seed.expectedWorkerId !== workerId
      || seed.projectId !== projectId || seed.revision !== revision || !JOB_ID.test(seed.id) || !SHA256.test(seed.sourceDigest)
      || ![WORKSPACE_CHAT, TEST_CHAT].includes(seed.profile?.kind) || seed.profile.source !== 'project' || seed.profile.turn !== 1
      || !validWorkspaceName(seed.profile.workspaceName) || (workspaceName !== undefined && workspaceName !== seed.profile.workspaceName)) continue;
    const bytes = originalBytes(home, seed);
    // Fail closed on a lost or corrupt latest matching seed rather than walking every old bundle in one request.
    return bytes ? { name: seed.profile.workspaceName, bytes } : null;
  }
  return null;
}

export const missingWorkspace = 'The original worker snapshot is unavailable. Choose whether to send the displayed commit before starting a new turn.';
