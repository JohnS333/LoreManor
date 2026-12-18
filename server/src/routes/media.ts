import { localPath } from '../services/oneDrive.js'
import { stat } from 'node:fs/promises'
import path from 'node:path'
import { raw, Router, type Request, type Response, type NextFunction } from 'express'
import { attachManualEventImage, uploadManualEventImage } from '../services/manualEventMedia.js'
import { loadCollection, PersistenceValidationError } from '../services/persistence.js'

const MEDIA_TYPES: Record<string, string> = {
  '.apng': 'image/apng',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.gif': 'image/gif',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.avi': 'video/x-msvideo',
  '.m4v': 'video/mp4',
  '.mkv': 'video/x-matroska',
  '.mov': 'video/quicktime',
  '.mp4': 'video/mp4',
  '.ogv': 'video/ogg',
  '.webm': 'video/webm',
}

export const mediaRouter = Router()

mediaRouter.post(
  '/media/manual-event-image',
  raw({ type: () => true, limit: '20mb' }),
  async (request: Request, response: Response, next: NextFunction) => {
    const mimeType = request.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() ?? ''
    if (!Buffer.isBuffer(request.body)) {
      response.status(400).json({ error: 'An image body is required.' })
      return
    }

    try {
      const result = request.query.eventID === undefined
        ? await uploadManualEventImage(request.query.projectDirectory, mimeType, request.body)
        : await attachManualEventImage(
          request.query.projectDirectory,
          request.query.eventID,
          mimeType,
          request.body,
        )
      response.status(201).json(result)
    } catch (error) {
      if (error instanceof PersistenceValidationError) {
        response.status(400).json({ error: error.message })
        return
      }
      next(error)
    }
  },
  (error: unknown, _request: Request, response: Response, next: NextFunction) => {
    if (typeof error === 'object' && error !== null && 'status' in error && error.status === 413) {
      response.status(413).json({ error: 'Pasted images must be 20 MB or smaller.' })
      return
    }
    next(error)
  },
)

mediaRouter.get('/media/file', async (request: Request, response: Response, next: NextFunction) => {
  const requested = request.query.filepath
  const filepath = typeof requested === 'string' ? localPath(requested) : undefined
  if (typeof filepath !== 'string' || !path.win32.isAbsolute(filepath)) {
    response.status(400).json({ error: 'Check the media path and local OneDrive configuration.' })
    return
  }

  try {
    const events = await loadCollection('events', request.query.projectDirectory)
    if (!events.some((event) => event.filepath && localPath(event.filepath) === filepath)) {
      response.status(404).json({ error: 'Media file is not attached to an event in this project.' })
      return
    }
  } catch (error) {
    if (error instanceof PersistenceValidationError) {
      response.status(400).json({ error: error.message })
      return
    }
    next(error)
    return
  }

  const contentType = MEDIA_TYPES[path.win32.extname(filepath).toLowerCase()]
  if (!contentType) {
    response.status(415).json({ error: 'The file is not a supported image or video.' })
    return
  }

  try {
    const fileStats = await stat(filepath)
    if (!fileStats.isFile()) {
      response.status(404).json({ error: 'Media file was not found.' })
      return
    }
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') {
      response.status(404).json({ error: 'Media file was not found.' })
      return
    }
    next(error)
    return
  }

  response.setHeader('Content-Type', contentType)
  response.setHeader('X-Content-Type-Options', 'nosniff')
  response.sendFile(filepath, { dotfiles: 'deny' }, (error) => {
    if (error) next(error)
  })
})
