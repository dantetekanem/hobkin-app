// A slot is a Pi extension's pending input request, not a prompt to its model. Never retry an uncertain action.
export function teamControlChannel(send) {
  let slot, pending;
  return {
    accept(record) {
      if (record.type !== 'extension_ui_request' || record.method !== 'input' || record.title !== 'pi-extended-teams:control:v1') return false;
      const receipt = JSON.parse(record.placeholder);
      slot = record.id;
      if (pending && receipt.replyTo === pending.id) {
        clearTimeout(pending.timer);
        if (typeof receipt.message === 'string') pending.resolve({ message: receipt.message });
        else pending.reject(Error(receipt.error || 'The subagent refused the request.'));
        pending = undefined;
      }
      return true;
    },
    async act(target) {
      if (pending) throw Error('A subagent action is in progress.');
      if (!slot) throw Error('Subagent controls are not available in this Pi process.');
      const waiter = Promise.withResolvers();
      const id = slot;
      slot = undefined;
      const timer = setTimeout(() => {
        pending = undefined;
        waiter.reject(Error('Pi did not confirm the action. Check the agent before trying again.'));
      }, 15000);
      pending = { ...waiter, id, timer };
      send({ type: 'extension_ui_response', id, value: JSON.stringify({ ...target, requestId: id }) });
      return waiter.promise;
    },
    close() {
      slot = undefined;
      if (pending) {
        clearTimeout(pending.timer);
        pending.reject(Error('The Pi process closed before confirming the action.'));
        pending = undefined;
      }
    },
  };
}
