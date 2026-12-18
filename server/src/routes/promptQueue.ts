import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { Router, type Response } from 'express'
import { activeJobs, finish, readJob, saveJob, type Job, type Work } from '../services/jobs.js'
import { validateProjectDirectory } from '../services/persistence.js'

export const promptRouter = Router()
const dev = import.meta.url.endsWith('.ts')
const worker = fileURLToPath(new URL(dev ? '../worker.ts' : '../worker.js', import.meta.url))
const alive = (pid?: number) => {
  if (!pid) return false
  try { process.kill(pid, 0); return true }
  catch (e) { return (e as NodeJS.ErrnoException).code !== 'ESRCH' }
}

function resume(job: Job) {
  if (job.finished || alive(job.pid) || alive(job.child)) return
  // The worker may have finished between listing the queue and checking its PID.
  job = readJob(job.id)
  if (job.finished || alive(job.pid) || alive(job.child)) return
  if (job.pid && job.action !== 'extract' && job.action !== 'generate') {
    finish(job, 409, { error: 'Download interrupted. Click Download to start the missing clip again.' })
    return
  }
  if (job.submitted && !job.answer) {
    finish(job, 409, { error: 'Gemini may have received this prompt. Automatic resubmission stopped to avoid a duplicate. Check the project before retrying.' })
    return
  }
  if (job.retryAt && job.retryAt > Date.now()) return
  const child = spawn(process.execPath, [...(dev ? ['--import', 'tsx'] : []), worker, job.id], {
    detached: true, windowsHide: true, stdio: 'ignore',
  })
  job.pid = child.pid
  saveJob(job)
  child.on('error', () => finish(job, 500, { error: 'Unable to start job worker.' }))
  child.unref()
}

export function recoverJobs() {
  for (const job of activeJobs()) resume(job)
}

function summary({ id, action, eventID, projectID, vod, retryAt, attempt }: Job) {
  return { id, action, eventID, projectID, videoID: vod?.videoID, retryAt, attempt }
}

export async function enqueue(work: Work, res: Response) {
  const projectDirectory = await validateProjectDirectory(work.projectDirectory)
  const existing = activeJobs().find(j => j.projectDirectory.toLowerCase() === projectDirectory.toLowerCase() &&
    (work.projectID ? j.projectID === work.projectID : !j.projectID && j.action === work.action && j.eventID === work.eventID))
  if (existing) {
    if (existing.action !== work.action || existing.eventID !== work.eventID || existing.vod?.videoID !== work.vod?.videoID) {
      res.status(409).json({ error: 'Another operation is already running.' })
    } else res.status(202).json(summary(existing))
    return
  }
  const job: Job = { ...work, projectDirectory, id: randomUUID(), retryAt: null, attempt: 0 }
  saveJob(job)
  resume(job)
  res.status(202).json(summary(job))
}

promptRouter.get('/prompts', async (req, res) => {
  const root = await validateProjectDirectory(req.query.projectDirectory)
  res.set('Cache-Control', 'no-store').json(activeJobs(true)
    .filter(job => job.projectDirectory.toLowerCase() === root.toLowerCase())
    .sort((a, b) => Number(!!a.finished) - Number(!!b.finished)).map(summary))
})

promptRouter.get('/prompts/:id', (req, res) => {
  res.set('Cache-Control', 'no-store')
  let job: Job
  try { job = readJob(req.params.id) } catch {
    res.status(404).json({ error: 'Job not found. Refresh the project to check saved results.' })
    return
  }
  if (!job.result) {
    res.status(202).json(summary(job))
    return
  }
  const { status, data, transcriptReused } = job.result
  if (status === 409 && !job.acknowledged) {
    job.acknowledged = true
    saveJob(job)
  }
  if (transcriptReused !== undefined) {
    res.set('Access-Control-Expose-Headers', 'X-Transcript-Reused')
    res.set('X-Transcript-Reused', String(transcriptReused))
  }
  res.status(status).json(data)
})
