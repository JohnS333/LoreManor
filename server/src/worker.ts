import { setTimeout as delay } from 'node:timers/promises'
import { attachJob, finish, readJob } from './services/jobs.js'
import { shortOperation } from './routes/shorts.js'
import { downloadVodEventClip } from './services/downloadedClips.js'
import { extractEventsForVod } from './services/eventExtraction.js'
import { getGeminiApiKey } from './services/geminiApiKey.js'
import { loadCollection, saveCollection } from './services/persistence.js'

async function run(id: string) {
  // Only start work after the parent has durably assigned this worker.
  let job = readJob(id)
  for (let i = 0; job.pid !== process.pid && i < 40; i++) {
    await delay(50)
    job = readJob(id)
  }
  if (job.pid !== process.pid || job.finished) return
  attachJob(job)
  const { projectDirectory: root, action, eventID, projectID, vod } = job
  try {
    if (action === 'extract') {
      if (!vod) throw new Error('Missing VOD.')
      const result = await extractEventsForVod(root, vod, await getGeminiApiKey(root), () => {})
      const vods = await loadCollection('vods', root)
      await saveCollection('vods', root, vods.map(v => v.videoID === vod.videoID ? { ...v, extractedEvents: true } : v))
      finish(job, 200, result.events, result.transcriptReused)
    } else if (action === 'clip') {
      finish(job, 200, await downloadVodEventClip(root, eventID))
    } else {
      if (!projectID) throw new Error('Missing group.')
      finish(job, 200, await shortOperation(root, projectID, action, eventID))
    }
  } catch (error) {
    finish(job, 400, { error: error instanceof Error ? error.message : 'Job failed.' })
  }
}

await run(process.argv[2])
