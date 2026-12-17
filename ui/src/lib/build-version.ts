const meta = (name: string) => typeof document === 'undefined' ? undefined : document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)?.content
export const appVersion = meta('hobkin-app-version') ?? (typeof __HOBKIN_VERSION__ === 'string' ? __HOBKIN_VERSION__ : 'unknown')
export const coreVersion = meta('hobkin-core-version') ?? (typeof __HOBKIN_CORE_VERSION__ === 'string' ? __HOBKIN_CORE_VERSION__ : 'unknown')
