import { join } from 'node:path';
import { getCurrentTools } from '@earendil-works/pi-ai';
import { openPiSession } from '../../src/cli/pi-session.mjs';

export function isolatePiHome(t, agentDir) {
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  t.after(() => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
  });
}

/**
 * A scripted model that does what a real one does with a tool that waits (103-lean-start): it loads the tool, then makes
 * the call it wanted. `play` answers each request's messages with `{ text, call: { name, arguments } }`.
 */
export function loadingFirst(play) {
  let wanted = null;
  return async messages => {
    if (wanted) {
      const call = wanted;
      wanted = null;
      return { call };
    }
    const reply = await play(messages);
    if (!reply.call || getCurrentTools(messages).some(tool => tool.name === reply.call.name)) return reply;
    wanted = reply.call;
    return { ...reply, call: { name: 'tool_search', arguments: { query: reply.call.name } } };
  };
}

/** Real SessionManager/resource loader; no provider, tools, private settings or network. */
export function fakePi(root, controls = new Map()) {
  const sessions = new Map();
  const opened = [];
  const dependencies = {
    agentDir: join(root, 'test-agent'),
    createSession: async ({ sessionManager, thinkingLevel, resourceLoader, tools }) => {
      const id = sessionManager.getSessionId();
      const control = controls.get(id) ?? {};
      const listeners = new Set();
      const savedModel = sessionManager.buildSessionContext().model;
      let busy = false;
      control.aborted = false;

      const session = {
        sessionId: id,
        sessionFile: sessionManager.getSessionFile(),
        thinkingLevel,
        resourceLoader,
        model: control.model ?? {
          provider: savedModel?.provider ?? 'fixture',
          id: savedModel?.modelId ?? 'local',
        },
        get messages() { return sessionManager.buildSessionContext().messages; },
        getSessionStats() {
          return {
            sessionId: id,
            cost: this.messages.filter(message => message.role === 'assistant').length * 0.25,
          };
        },
        subscribe(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        async prompt(text, options = {}) {
          if (busy) throw Error('Concurrent fake SDK turn');
          busy = true;
          control.calls = (control.calls ?? 0) + 1;
          try {
            const content = options.images ? [{ type: 'text', text }, ...options.images] : text;
            sessionManager.appendMessage({ role: 'user', content, timestamp: Date.now() });
            options.preflightResult?.(true);
            control.started?.resolve();
            await control.gate?.promise;
            if (control.aborted) throw Error('Aborted');
            sessionManager.appendMessage({
              role: 'assistant',
              content: [{ type: 'text', text: control.reply ?? `Reply: ${text}` }],
              timestamp: Date.now(),
              stopReason: 'stop',
              usage: { cost: { total: 0.25 } },
            });
            for (const listener of listeners) listener({ type: 'agent_settled' });
          } finally {
            busy = false;
          }
        },
        async sendCustomMessage(message, options) {
          sessionManager.appendCustomMessageEntry(message.customType, message.content, message.display, message.details);
          if (options.triggerTurn) await this.prompt('Respond to the scheduled message.');
        },
        async abort() {
          control.aborted = true;
          control.gate?.resolve();
        },
        async bindExtensions() {},
        getActiveToolNames() { return [...tools]; },
        // What Pi had queued and not read, which a stop takes back. This fake queues nothing.
        async clearQueue() { return { steering: [], followUp: [] }; },
        dispose() { control.disposed = true; },
      };
      controls.set(id, control);
      sessions.set(id, session);
      opened.push(id);
      return { session };
    },
  };
  return {
    controls,
    sessions,
    opened,
    dependencies,
    createMain: options => openPiSession(options, dependencies),
  };
}
