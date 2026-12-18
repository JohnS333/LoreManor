import { win32 as path } from 'node:path'

export const oneDriveRoot = () => process.env.OneDrive || process.env.OneDriveConsumer || process.env.OneDriveCommercial

export const isOneDrivePath = (value: string) => /^OneDrive(?:[\\/]|$)/i.test(value)

export function portablePath(value: string): string {
  const root = oneDriveRoot()
  const normalized = path.normalize(value)
  if (root && path.isAbsolute(value)) {
    const relative = path.relative(root, normalized)
    if (!path.isAbsolute(relative) && !/^\.\.(?:\\|$)/.test(relative)) {
      return path.join('OneDrive', relative)
    }
  }
  if (!root) return value
  // Older projects used a drive root or a Windows user profile.
  return normalized.replace(/^[a-z]:\\(?:Users\\[^\\]+\\)?OneDrive(?=\\|$)/i, 'OneDrive')
}

export function localPath(value: string): string | undefined {
  const portable = portablePath(value)
  if (!isOneDrivePath(portable)) return path.isAbsolute(value) ? value : undefined
  const root = oneDriveRoot()
  if (!root) return path.isAbsolute(value) ? value : undefined
  const suffix = portable.slice('OneDrive'.length)
  if (suffix.includes(':')) return undefined
  return path.join(root, suffix)
}
