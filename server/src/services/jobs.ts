import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync, unlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import type { Vod } from '../../../shared/types/api.js'

export type Work = { projectDirectory: string, projectID?: string, eventID?: string, vod?: Vod,
  action: 'generate' | 'download' | 'redownload' | 'extract' | 'clip' }
export type Job = Work & {
  id: string
  pid?: number
  child?: number
  attempt: number
  retryAt: number | null
  submitted?: boolean
  answer?: string
  finished?: number
  acknowledged?: boolean
  result?: { status: number, data: unknown, transcriptReused?: boolean }
}

const directory = process.env.LOREMANOR_JOB_DIR || path.join(homedir(), '.loremanor', 'jobs')
function filename(id: string) {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error('Invalid job ID.')
  return path.join(directory, id + '.json')
}

export function saveJob(job: Job) {
  mkdirSync(directory, { recursive: true })
  const target = filename(job.id)
  const temp = target + '.' + randomUUID() + '.tmp'
  writeFileSync(temp, JSON.stringify(job), { flag: 'wx', flush: true, mode: 0o600 })
  renameSync(temp, target)
}

export function readJob(id: string): Job {
  return JSON.parse(readFileSync(filename(id), 'utf8'))
}

export function activeJobs(includeInterrupted = false) {
  mkdirSync(directory, { recursive: true })
  const jobs: Job[] = []
  for (const name of readdirSync(directory)) {
    if (!name.endsWith('.json')) continue
    const job = readJob(name.slice(0,-5))
    if (!job.finished) jobs.push(job)
    else if (Date.now() - job.finished > 86400000) unlinkSync(filename(job.id))
    else if (includeInterrupted && job.result?.status === 409 && !job.acknowledged) jobs.push(job)
  }
  return jobs
}

export function finish(job: Job, status: number, data: unknown, transcriptReused?: boolean) {
  job.finished = Date.now()
  job.result = { status, data, transcriptReused }
  delete job.answer
  saveJob(job)
}

// A worker handles one job. Save the dispatch boundary before any paid request.
export let currentJob: Job | undefined
export function attachJob(job: Job) { currentJob = job }
export function checkpoint(changes: Partial<Job>) {
  if (currentJob) saveJob(Object.assign(currentJob, changes))
}
