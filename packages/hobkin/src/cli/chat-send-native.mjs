export const staleChat = () => Object.assign(Error('The chat recipient is no longer available for this message.'), { code: 'CHAT_STALE' });
