import { enqueue } from './promptQueue.js'
import { Router } from 'express'
import { PersistenceValidationError } from '../services/persistence.js'
import { listDownloadedClipEventIDs } from '../services/downloadedClips.js'

export const eventsRouter = Router()

eventsRouter.get('/clips/downloaded', async (request, response, next) => {
  try {
    response.json(await listDownloadedClipEventIDs(request.query.projectDirectory))
  } catch (error) {
    if (error instanceof PersistenceValidationError) {
      response.status(400).json({ error: error.message })
      return
    }
    next(error)
  }
})

eventsRouter.post('/clips/download', async (req, res) => {
  await enqueue({ action: 'clip', projectDirectory: req.body.projectDirectory, eventID: req.body.eventID }, res)
})

eventsRouter.post('/events/fetch', async (req, res) => {
  await enqueue({ action: 'extract', projectDirectory: req.body.projectDirectory, vod: req.body.vod }, res)
})
