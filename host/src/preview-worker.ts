import { closeSync, fstatSync, openSync, readSync, realpathSync, statSync } from 'node:fs'
import { parentPort } from 'node:worker_threads'
import type { PreviewRequest, PreviewReply } from './preview-reader.ts'
import { readPreview, type FileAccess } from './files.ts'
import { Unavailable } from './unavailable.ts'

// Avoid queuing each chunk behind unrelated jobs in the host's shared filesystem pool.
const direct: FileAccess = {
  realpath: realpathSync.native,
  stat: statSync,
  open(path, flags) {
    const fd = openSync(path, flags)
    return {
      stat: (options) => fstatSync(fd, options),
      read: (buffer, offset, length, position) => ({ bytesRead: readSync(fd, buffer, offset, length, position) }),
      close: () => closeSync(fd),
    }
  },
}

const port = parentPort!
port.on('message', async ({ id, path, known }: PreviewRequest) => {
  let reply: PreviewReply
  try {
    reply = { id, file: await readPreview(path, known, direct) }
  } catch (error) {
    reply = { id, unavailable: error instanceof Unavailable, message: error instanceof Error ? error.message : String(error) }
  }
  port.postMessage(reply)
})
