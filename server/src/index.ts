import { promptRouter, recoverJobs } from './routes/promptQueue.js'
import { shortsRouter } from './routes/shorts.js'
import cors from 'cors'
import express from 'express'
import { eventsRouter } from './routes/events.js'
import { healthRouter } from './routes/health.js'
import { mediaRouter } from './routes/media.js'
import { persistenceRouter } from './routes/persistence.js'
import { settingsRouter } from './routes/settings.js'

const app = express()
const port = Number(process.env.PORT) || 3001

app.use(cors())
app.use(express.json({ limit: '2mb' }))
app.use('/api', promptRouter)
app.use('/api', shortsRouter)
app.use('/api', healthRouter)
app.use('/api', eventsRouter)
app.use('/api', mediaRouter)
app.use('/api', persistenceRouter)
app.use('/api', settingsRouter)

app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
  console.error(error)
  response.status(500).json({ error: 'The server operation failed.' })
})

app.listen(port, () => {
  recoverJobs()
  setInterval(recoverJobs, 15000).unref()
  console.log(`LoreManor API listening on http://localhost:${port}`)
})
