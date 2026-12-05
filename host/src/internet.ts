// A response from either independent site proves a route, regardless of its HTTP status.
// No credentials, model calls, response body or user data are needed.
export async function internetReachable(request: (url: string, init: RequestInit) => Promise<Response> = fetch): Promise<boolean> {
  for (const site of ['https://github.com/', 'https://www.apple.com/']) {
    try {
      await request(site, { method: 'HEAD', redirect: 'manual', credentials: 'omit', signal: AbortSignal.timeout(3000) })
      return true
    } catch { /* Try the other route before declaring an outage. */ }
  }
  return false
}
