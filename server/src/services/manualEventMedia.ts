import { portablePath } from './oneDrive.js'
import { randomUUID } from 'node:crypto'
import { mkdir, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { LoreEvent } from '../../../shared/types/api.js'
import { loadCollection, PersistenceValidationError, saveCollection, validateProjectDirectory } from './persistence.js'

const IMAGE_EXTENSIONS: Record<string, string> = {
  'image/gif': '.gif',
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
}

const hasValidImageSignature = (mimeType: string, image: Buffer) => {
  if (mimeType === 'image/png') return image.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  if (mimeType === 'image/jpeg') return image[0] === 255 && image[1] === 216 && image[2] === 255
  if (mimeType === 'image/gif') return image.subarray(0, 6).toString('ascii').match(/^GIF8[79]a$/) !== null
  if (mimeType === 'image/webp') {
    return image.subarray(0, 4).toString('ascii') === 'RIFF' &&
      image.subarray(8, 12).toString('ascii') === 'WEBP'
  }
  return false
}

const getImageExtension = (mimeType: string, image: Buffer) => {
  const extension = IMAGE_EXTENSIONS[mimeType]
  if (!extension || image.length === 0 || !hasValidImageSignature(mimeType, image)) {
    throw new PersistenceValidationError('Paste a valid PNG, JPEG, GIF, or WebP image.')
  }
  return extension
}

const writeManualEventImage = async (
  directory: string,
  filenamePrefix: string,
  extension: string,
  image: Buffer,
) => {
  const mediaDirectory = path.win32.join(directory, 'media', 'manual-events')
  await mkdir(mediaDirectory, { recursive: true })
  const filepath = path.win32.join(mediaDirectory, `${filenamePrefix}-${randomUUID()}${extension}`)
  await writeFile(filepath, image, { flag: 'wx' })
  return filepath
}

export async function uploadManualEventImage(
  projectDirectory: unknown,
  mimeType: string,
  image: Buffer,
): Promise<{ filepath: string }> {
  const directory = await validateProjectDirectory(projectDirectory)
  const extension = getImageExtension(mimeType, image)
  const filepath = await writeManualEventImage(directory, 'pasted-image', extension, image)
  return { filepath: portablePath(filepath) }
}

export async function attachManualEventImage(
  projectDirectory: unknown,
  eventID: unknown,
  mimeType: string,
  image: Buffer,
): Promise<{ filepath: string; events: LoreEvent[] }> {
  const directory = await validateProjectDirectory(projectDirectory)
  if (typeof eventID !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(eventID)) {
    throw new PersistenceValidationError('eventID is invalid.')
  }
  const extension = getImageExtension(mimeType, image)

  const events = await loadCollection('events', directory)
  const targetEvent = events.find((event) => event.eventID === eventID)
  if (targetEvent?.sourceType !== 'manual') {
    throw new PersistenceValidationError('Images can only be attached to a saved manual event.')
  }

  const localFile = await writeManualEventImage(directory, eventID, extension, image)
  const filepath = portablePath(localFile)
  const updatedEvents = events.map((event) =>
    event.eventID === eventID ? { ...event, filepath } : event,
  )

  try {
    await saveCollection('events', directory, updatedEvents)
  } catch (error) {
    try {
      await unlink(localFile)
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        'Unable to save the event image or clean up its file.',
      )
    }
    throw error
  }

  return { filepath, events: updatedEvents }
}
