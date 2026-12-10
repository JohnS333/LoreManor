import { Router } from 'express'
import {
  GeminiApiKeyValidationError,
  getGeminiApiKeyStatus,
  removeGeminiApiKey,
  saveGeminiApiKey,
} from '../services/geminiApiKey.js'
import { PersistenceValidationError } from '../services/persistence.js'

export const settingsRouter = Router()

settingsRouter.get('/settings/gemini-api-key', async (request, response, next) => {
  try {
    const configured = await getGeminiApiKeyStatus(request.query.projectDirectory)
    response.json({ configured })
  } catch (error) {
    if (error instanceof PersistenceValidationError) {
      response.status(400).json({ error: error.message })
      return
    }
    next(error)
  }
})

settingsRouter.put('/settings/gemini-api-key', async (request, response, next) => {
  try {
    await saveGeminiApiKey(request.body?.projectDirectory, request.body?.apiKey)
    response.json({ configured: true })
  } catch (error) {
    if (error instanceof PersistenceValidationError || error instanceof GeminiApiKeyValidationError) {
      response.status(400).json({ error: error.message })
      return
    }
    next(error)
  }
})

settingsRouter.delete('/settings/gemini-api-key', async (request, response, next) => {
  try {
    await removeGeminiApiKey(request.query.projectDirectory)
    response.json({ configured: false })
  } catch (error) {
    if (error instanceof PersistenceValidationError) {
      response.status(400).json({ error: error.message })
      return
    }
    next(error)
  }
})
