/** Host and app may bundle this module separately. Only the admitting runner owns grants. */
export function routineBrowserForAgent(app, agent) {
  return app?.runner?.routineBrowserForAgent?.(agent);
}

export function routineBrowserForToken(app, token) {
  return app?.runner?.routineBrowserForToken?.(token);
}
