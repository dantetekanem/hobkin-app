// Browser-safe validation for opaque resource identifiers; intentionally does not normalize or access paths.
const deviceNamespace = value => value.startsWith('\\\\?\\') || value.startsWith('\\\\.\\') || value.startsWith('\\??\\') || value.startsWith('//?/') || value.startsWith('//./')
const driveAbsolute = value => /^[a-z]:[\\/]/i.test(value)
const uncAbsolute = value => /^\\\\[^\\/]+[\\/][^\\/]+(?:[\\/].*)?$/.test(value)

export function isQualifiedResourcePath(value) {
  if (typeof value !== 'string' || !value || deviceNamespace(value) || /^[a-z][a-z\d+.-]*:\/\//i.test(value)) return false
  // A single leading slash is unambiguous POSIX; // is reserved here to avoid URL-authority ambiguity.
  return (value.startsWith('/') && !value.startsWith('//')) || driveAbsolute(value) || uncAbsolute(value)
}
