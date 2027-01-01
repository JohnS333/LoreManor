import { win32 as path } from 'node:path'

const oneDriveRoots = () =>
  [process.env.OneDrive, process.env.OneDriveConsumer, process.env.OneDriveCommercial]
    .filter((root): root is string => Boolean(root))

export const oneDriveRoot = () => oneDriveRoots()[0]

export const isOneDrivePath = (value: string) => /^OneDrive(?:[\\/]|$)/i.test(value)

const matchingOneDriveRoot = (absolutePath: string) =>
  oneDriveRoots()
    .sort((left, right) => right.length - left.length)
    .find((root) => {
      const relative = path.relative(root, absolutePath)
      return !path.isAbsolute(relative) && !/^\.\.(?:\\|$)/.test(relative)
    })

export function portablePath(value: string): string {
  const root = oneDriveRoot()
  const normalized = path.normalize(value)
  if (path.isAbsolute(value)) {
    const matchingRoot = matchingOneDriveRoot(normalized)
    if (matchingRoot) return path.join('OneDrive', path.relative(matchingRoot, normalized))
  }
  if (!root) return value
  // Older projects used a drive root or a Windows user profile.
  return normalized.replace(/^[a-z]:\\(?:Users\\[^\\]+\\)?OneDrive(?=\\|$)/i, 'OneDrive')
}

export function localPath(value: string): string | undefined {
  if (path.isAbsolute(value) && matchingOneDriveRoot(path.normalize(value))) {
    return path.normalize(value)
  }
  const portable = portablePath(value)
  if (!isOneDrivePath(portable)) return path.isAbsolute(value) ? value : undefined
  const root = oneDriveRoot()
  if (!root) return path.isAbsolute(value) ? value : undefined
  const suffix = portable.slice('OneDrive'.length)
  if (suffix.includes(':')) return undefined
  return path.join(root, suffix)
}
