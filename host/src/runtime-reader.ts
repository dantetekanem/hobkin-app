/** Read the committed runtime view without copying it; older installed runtimes expose only state(). */
export function runtimeDocument<T>(runtime: { document?: () => Promise<T>; state: () => Promise<T> }): Promise<T> {
  return runtime.document ? runtime.document() : runtime.state()
}
