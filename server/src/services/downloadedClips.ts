import { checkpoint } from './jobs.js'
import { createHash, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readdir, rename, rm, rmdir, stat, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { LoreEvent, Vod } from '../../../shared/types/api.js'
import { fetchVodTranscript } from './eventExtraction.js'
import { loadCollection, validateProjectDirectory } from './persistence.js'

const DOWNLOAD_DIRECTORY = 'downloaded-clips'
const CLIPPER_PATH = fileURLToPath(new URL('../scripts/clipper.py', import.meta.url))
const CLIPPER_TIMEOUT_MS = 30 * 60 * 1000
const VOD_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/
const VTT_TIMESTAMP_PATTERN = /^(?:(\d+):)?([0-5]\d):([0-5]\d)\.(\d{3})$/
const EVENT_TIMESTAMP_PATTERN = /^(?:(\d+):([0-5]\d):([0-5]\d)|(\d+):([0-5]\d))(?:\.(\d+))?$/

export class ClipDownloadValidationError extends Error {}

export class ClipDownloadError extends Error {}

const isNodeError = (error: unknown): error is NodeJS.ErrnoException =>
  error instanceof Error && 'code' in error

export const eventFilePrefix = (eventID: string) => {
  const readableID = eventID.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80) || 'event'
  const uniqueSuffix = createHash('sha256').update(eventID).digest('hex').slice(0, 12)
  return `${readableID}-${uniqueSuffix}`
}

export function shortClipPrefix(event: LoreEvent) {
  const time = Date.parse(event.datetime || '')
  const timestamp = Number.isFinite(time)
    ? new Date(time).toISOString().replaceAll(':', '-')
    : 'undated'
  const suffix = createHash('sha256').update(event.eventID).digest('hex').slice(0, 8)
  return timestamp + '-' + suffix
}

const parseVttTimestamp = (value: string): number | null => {
  const match = VTT_TIMESTAMP_PATTERN.exec(value)
  if (!match) return null
  const [, hours = '0', minutes, seconds, milliseconds] = match
  return Number(hours) * 3_600_000 + Number(minutes) * 60_000 +
    Number(seconds) * 1_000 + Number(milliseconds)
}

const parseEventTimestamp = (value: string): number | null => {
  const match = EVENT_TIMESTAMP_PATTERN.exec(value)
  if (!match) return null
  const [, hours, hmsMinutes, hmsSeconds, mmMinutes, mmSeconds, fraction] = match
  const totalMilliseconds = Number(hours ?? 0) * 3_600_000 +
    Number(hmsMinutes ?? mmMinutes) * 60_000 +
    Number(hmsSeconds ?? mmSeconds) * 1_000 +
    Math.round(Number(fraction ? `0.${fraction}` : 0) * 1_000)
  return Number.isFinite(totalMilliseconds) ? totalMilliseconds : null
}

const formatTimestamp = (milliseconds: number) => {
  const totalMilliseconds = Math.max(0, Math.round(milliseconds))
  const hours = Math.floor(totalMilliseconds / 3_600_000)
  const minutes = Math.floor((totalMilliseconds % 3_600_000) / 60_000)
  const seconds = Math.floor((totalMilliseconds % 60_000) / 1_000)
  const fraction = totalMilliseconds % 1_000
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:` +
    `${String(seconds).padStart(2, '0')}.${String(fraction).padStart(3, '0')}`
}

const createSegmentVtt = (transcript: string, start: number, end: number) => {
  const cues: string[] = []
  for (const block of transcript.replace(/^\uFEFF/, '').split(/\r?\n\s*\r?\n/)) {
    const lines = block.split(/\r?\n/)
    const timingLineIndex = lines.findIndex((line) => line.includes('-->'))
    if (timingLineIndex < 0) continue

    const timingLine = lines[timingLineIndex]
    const timingMatch = /^(\S+)\s+-->\s+(\S+)(.*)$/.exec(timingLine)
    if (!timingMatch) continue
    const cueStart = parseVttTimestamp(timingMatch[1])
    const cueEnd = parseVttTimestamp(timingMatch[2])
    if (cueStart === null || cueEnd === null || cueEnd <= start || cueStart >= end) continue

    const clippedStart = Math.max(cueStart, start) - start
    const clippedEnd = Math.min(cueEnd, end) - start
    lines[timingLineIndex] = `${formatTimestamp(clippedStart)} --> ${formatTimestamp(clippedEnd)}${timingMatch[3]}`
    cues.push(lines.slice(timingLineIndex).join('\n'))
  }
  return `WEBVTT\n\n${cues.join('\n\n')}${cues.length ? '\n' : ''}`
}

const validateVodUrl = (vod: Vod) => {
  let url: URL
  try {
    url = new URL(vod.videoURL)
  } catch {
    throw new ClipDownloadValidationError('The event source is not a valid YouTube VOD.')
  }
  const videoID = url.hostname === 'youtu.be'
    ? url.pathname.slice(1).split('/')[0]
    : url.searchParams.get('v')
  if (
    url.protocol !== 'https:' ||
    !['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be'].includes(url.hostname) ||
    url.username ||
    url.password ||
    videoID !== vod.videoID ||
    !VOD_ID_PATTERN.test(vod.videoID)
  ) {
    throw new ClipDownloadValidationError('The event source is not a valid YouTube VOD.')
  }
}

const runClipper = (vod: Vod, event: LoreEvent, outputPath: string) =>
  new Promise<void>((resolve, reject) => {
    const child = spawn(
      process.env.PYTHON_EXECUTABLE || 'python',
      [CLIPPER_PATH, vod.videoURL, event.starttime, event.endtime, outputPath],
      { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] },
    )
    checkpoint({ child: child.pid })
    let stderr = ''
    let settled = false
    const timeout = setTimeout(() => {
      child.kill()
      fail(new ClipDownloadError('Clip download timed out.'))
    }, CLIPPER_TIMEOUT_MS)

    const fail = (error: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      reject(error)
    }

    child.stderr.on('data', (chunk) => {
      stderr = `${stderr}${chunk.toString()}`.slice(-4000)
    })
    child.once('error', (error) => {
      if (isNodeError(error) && error.code === 'ENOENT') {
        fail(new ClipDownloadError('Python is required to run clipper.py and must be available on PATH.'))
        return
      }
      fail(new ClipDownloadError(`Could not start clipper.py: ${error.message}`))
    })
    child.once('close', (code) => {
      if (settled) return
      if (code !== 0) {
        const details = stderr.trim().slice(-2000)
        fail(new ClipDownloadError(
          `clipper.py could not download this VOD segment.${details ? ` ${details}` : ` Exit code ${code}.`}`,
        ))
        return
      }
      settled = true
      clearTimeout(timeout)
      resolve()
    })
  })

const getEventAndVod = async (projectDirectory: string, eventID: string) => {
  const [events, vods] = await Promise.all([
    loadCollection('events', projectDirectory),
    loadCollection('vods', projectDirectory),
  ])
  const event = events.find((item) => item.eventID === eventID)
  if (!event || event.sourceType !== 'VOD' || !event.vodId) {
    throw new ClipDownloadValidationError('A VOD event is required to download a clip.')
  }
  const vod = vods.find((item) => item.videoID === event.vodId)
  if (!vod) throw new ClipDownloadValidationError('The event VOD could not be found in this project.')
  validateVodUrl(vod)

  const start = parseEventTimestamp(event.starttime)
  const end = parseEventTimestamp(event.endtime)
  if (start === null || end === null || end <= start) {
    throw new ClipDownloadValidationError('The event has invalid clip timestamps.')
  }
  return { event, vod, start, end }
}

export async function listDownloadedClipEventIDs(projectDirectoryInput: unknown): Promise<string[]> {
  const projectDirectory = await validateProjectDirectory(projectDirectoryInput)
  const [events, fileNames] = await Promise.all([
    loadCollection('events', projectDirectory),
    readdir(path.win32.join(projectDirectory, DOWNLOAD_DIRECTORY)).catch((error: unknown) => {
      if (isNodeError(error) && error.code === 'ENOENT') return []
      throw error
    }),
  ])
  const files = new Set(fileNames)
  return events
    .filter((event) => {
      if (event.sourceType !== 'VOD') return false
      const prefix = eventFilePrefix(event.eventID)
      return files.has(`${prefix}.mp4`) && files.has(`${prefix}.vtt`)
    })
    .map((event) => event.eventID)
}

// Only run after the queue has given this job exclusive use of the clip.
export async function clearPartialClip(directory: string, prefix: string) {
  const entries = await readdir(directory, { withFileTypes: true })
  const scratchFiles = new Set([prefix + '.mp4.part', prefix + '.mp4', prefix + '.vtt'])
  for (const entry of entries) {
    if (entry.isFile() && entry.name === prefix + '.mp4.part') {
      await unlink(path.join(directory, entry.name))
    }
    if (!entry.isDirectory() || !/^\.clip-[a-f0-9-]{36}(?:-[a-zA-Z0-9]{6})?$/.test(entry.name)) continue
    const scratch = path.join(directory, entry.name)
    const files = await readdir(scratch, { withFileTypes: true }).catch(error => {
      if (isNodeError(error) && error.code === 'ENOENT') return []
      throw error
    })
    const matching = files.filter(item => item.isFile() && scratchFiles.has(item.name))
    if (!matching.length) continue
    for (const item of matching) await unlink(path.join(scratch, item.name))
    if (matching.length === files.length) await rmdir(scratch)
  }
}

export async function downloadVodEventClip(projectDirectoryInput: unknown, eventIDInput: unknown, destination?: string, legacyName = false) {
  const projectDirectory = await validateProjectDirectory(projectDirectoryInput)
  if (typeof eventIDInput !== 'string' || !eventIDInput.trim()) {
    throw new ClipDownloadValidationError('eventID must be a non-empty string.')
  }

  const { event, vod, start, end } = await getEventAndVod(projectDirectory, eventIDInput)
  const downloadDirectory = destination ?? path.win32.join(projectDirectory, DOWNLOAD_DIRECTORY)
  await mkdir(downloadDirectory, { recursive: true })
  const prefix = destination && !legacyName ? shortClipPrefix(event) : eventFilePrefix(event.eventID)
  if (!destination) {
    const complete = await listDownloadedClipEventIDs(projectDirectory)
    if (!complete.includes(eventIDInput)) await clearPartialClip(downloadDirectory, prefix)
  }
  const stagingDirectory = await mkdtemp(path.join(downloadDirectory, '.clip-' + randomUUID() + '-'))
  const stagedMp4Path = path.win32.join(stagingDirectory, `${prefix}.mp4`)
  const stagedVttPath = path.win32.join(stagingDirectory, `${prefix}.vtt`)
  const finalMp4Path = path.win32.join(downloadDirectory, `${prefix}.mp4`)
  const finalVttPath = path.win32.join(downloadDirectory, `${prefix}.vtt`)

  try {
    const { transcript } = await fetchVodTranscript(projectDirectory, vod, () => undefined)
    const segmentVtt = createSegmentVtt(transcript, start, end)
    await writeFile(stagedVttPath, segmentVtt, 'utf8')
    await runClipper(vod, event, stagedMp4Path)
    checkpoint({ child: undefined })
    const clipStats = await stat(stagedMp4Path)
    if (!clipStats.isFile() || clipStats.size === 0) {
      throw new ClipDownloadError('clipper.py completed without creating a valid MP4 clip.')
    }

    await rename(stagedMp4Path, finalMp4Path)
    await rename(stagedVttPath, finalVttPath)
    return { eventID: event.eventID }
  } finally {
    await rm(stagingDirectory, { recursive: true, force: true })
  }
}
