import { systemPrompt } from './prompts.mjs';
import { assertAttempt, check, headOf, packetAt, packetHash, trailOf } from './packet-scope.mjs';

/** Only the bundled, file-tool-only packet harness calls this. The brief is a task, never a system prompt or tool configuration. */
export function packetWorkerSetup({ workspace, job }) {
  const { profile, revision } = job;
  assertAttempt(profile, job.id);
  check(headOf(workspace) === revision, 'The worker checkout is not the packet revision.');
  const { packet } = packetAt(workspace, revision, profile.area, profile.packet);
  check(packetHash(packet) === profile.packetHash, 'The packet does not match its committed queue.');
  const trail = trailOf(packet.area, packet.id);
  const system = `${systemPrompt('ludicrous-packet-worker')}\n\nPacket: ${packet.id}\nArea: ${packet.area}\nRevision: ${revision}\nOwned paths:\n${packet.paths.map(path => `- ${path}`).join('\n')}\nTrail: ${trail}\nPacket-Attempt: ${job.id}`;
  return { system, writable: [...packet.paths, trail] };
}
