import { spawn } from 'node:child_process';
import { constants } from 'node:os';
import { isolated, watchProgram } from './end-program.mjs';

// This file runs once per command inside sandbox-exec, never in the host. Only its own child tree shares this sandbox.
// XNU bsd/sys/proc_info_private.h: PROC_PIDT_BSDINFOWITHUNIQID = proc_bsdinfo (136 bytes) + proc_uniqidentifierinfo (56).
// bsd/kern/proc_info.c: psignal_by_audit_token checks the version and takes a reference to that identity before delivery.
function kernel(at, armed) {
  const { dlopen, ptr } = require('bun:ffi');
  const { symbols } = dlopen('/usr/lib/libSystem.B.dylib', {
    proc_pidinfo: { args: ['i32', 'i32', 'u64', 'ptr', 'i32'], returns: 'i32' },
    proc_listchildpids: { args: ['i32', 'ptr', 'i32'], returns: 'i32' },
    sandbox_check: { args: ['i32', 'ptr', 'i32'], returns: 'i32' },
    // An observing test runner gets no binding capable of sending a signal.
    ...(armed ? { proc_signal_with_audittoken: { args: ['ptr', 'i32'], returns: 'i32' } } : {}),
  });
  const info = Buffer.alloc(192);
  const pids = new Int32Array(4096);
  return {
    self: process.pid,
    isolated: () => symbols.sandbox_check(process.pid, null, 0) === 1 && isolated(at, process.env),
    read(pid) {
      if (symbols.proc_pidinfo(pid, 18, 0, ptr(info), info.length) !== info.length) return null;
      return {
        pid: info.readUInt32LE(12), parent: info.readUInt32LE(16), group: info.readUInt32LE(100),
        id: info.readBigUInt64LE(152), parentId: info.readBigUInt64LE(160), version: info.readUInt32LE(168),
      };
    },
    children(pid) {
      const count = symbols.proc_listchildpids(pid, ptr(pids), pids.byteLength);
      return count > 0 && count < pids.length ? pids.subarray(0, count) : [];
    },
    send: armed ? token => symbols.proc_signal_with_audittoken(ptr(token), constants.signals.SIGKILL) : () => {},
  };
}

function run([mode, cwd, command, ...args]) {
  const at = process.cwd();
  if (!['observe', 'guard'].includes(mode)) process.exit(125);
  const system = kernel(at, mode === 'guard');
  if (!system.isolated() || system.read(process.pid)?.pid !== process.pid) process.exit(125);
  const child = spawn('/bin/sh', ['-c', 'exec /usr/bin/nice -n 10 "$@" 2>&1', 'sh', command, ...args], {
    cwd, detached: true, stdio: ['ignore', 'inherit', 'ignore'],
  });
  child.once('error', () => process.exit(125));
  child.once('exit', code => process.exit(code ?? 125));
  watchProgram(child, system, process.stdin);
}

if (import.meta.main) {
  try {
    run(process.argv.slice(2));
  } catch {
    // Missing isolation, ABI or launch support is unknown, never a failed type check or an unsandboxed retry.
    process.exit(125);
  }
}
