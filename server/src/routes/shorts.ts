import { enqueue } from './promptQueue.js'
import { Router } from 'express'
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { copyFile, mkdir, rm, readFile, rename, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { loadCollection, validateProjectDirectory } from '../services/persistence.js'
import { clearPartialClip, downloadVodEventClip, eventFilePrefix, shortClipPrefix } from '../services/downloadedClips.js'
import { localPath } from '../services/oneDrive.js'
import { getGeminiApiKey } from '../services/geminiApiKey.js'
import { generateBrief, type ShortClipContext } from '../services/shortBrief.js'

const VOD_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/

export const shortsRouter = Router()

async function copyMedia(source: string, destination: string) {
  const temp = destination + '.copy-' + randomUUID()
  try {
    await copyFile(source, temp)
    await rename(temp, destination)
  } finally {
    await rm(temp, { force: true })
  }
}

async function exists(file: string) {
  try {
    const info = await stat(file)
    return info.isFile() && info.size > 0
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

shortsRouter.post('/shorts/:action', async (req, res) => {
  const { projectDirectory, projectID, eventID } = req.body
  const action = req.params.action
  if (action === 'details') {
    res.json(await shortOperation(projectDirectory, projectID, action))
  } else if (action === 'open-folder') {
    try {
      const root = await validateProjectDirectory(projectDirectory)
      const projects = await loadCollection('shortformProjects', root)
      const project = projects.find(p => p.projectID === projectID)
      if (!project) {
        res.status(404).json({ error: 'Shortform group not found.' })
        return
      }

      const folder = path.join(root, 'shortformVideos', project.projectID)
      await mkdir(folder, { recursive: true })
      await new Promise<void>((resolve, reject) => {
        const explorer = spawn('explorer.exe', [folder], { detached: true, stdio: 'ignore' })
        explorer.once('error', reject)
        explorer.once('spawn', () => {
          explorer.unref()
          resolve()
        })
      })
      res.json({ opened: true })
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : 'Could not open the group folder.' })
    }
  } else if (action === 'download' || action === 'redownload' || action === 'generate') {
    await enqueue({ projectDirectory, projectID, eventID, action }, res)
  } else res.sendStatus(404)
})

export async function shortOperation(projectDirectory: string, projectID: string, action: string, eventID?: string) {
  const root = await validateProjectDirectory(projectDirectory)
  const projects = await loadCollection('shortformProjects', root)
  const project = projects.find(p => p.projectID === projectID)
  if (!project) throw new Error('Short not found.')
  const folder = path.join(root, 'shortformVideos', project.projectID)
  const [allEvents, vods] = await Promise.all([
    loadCollection('events', root),
    loadCollection('vods', root),
  ])
  const vodsById = new Map(vods.map(vod => [vod.videoID, vod]))
  const events = allEvents
    .filter(e => project.referencedEvents.includes(e.eventID))
    .sort((a,b) => (a.datetime ? Date.parse(a.datetime) : Infinity) - (b.datetime ? Date.parse(b.datetime) : Infinity))
  const ready: string[] = []
  const clips: ShortClipContext[] = []
  const dates: string[] = []
  for (const event of events) {
    const id = event.eventID
    const vod = event.sourceType === 'VOD'
    const source = event.filepath && localPath(event.filepath)
    const ext = vod ? '.mp4' : source && path.extname(source).toLowerCase()
    const replace = action === 'redownload' && eventID === id
    const download = replace || (action === 'download' && (!eventID || eventID === id))
    if (!ext || !['.mp4', '.mov', '.webm'].includes(ext)) {
      if (download && eventID) throw new Error('Link an MP4, MOV or WebM video on the Events page.')
      continue
    }
    const legacy = eventFilePrefix(id)
    const timestamped = shortClipPrefix(event)
    const legacyReady = await exists(path.join(folder, legacy + ext)) &&
      (!vod || await exists(path.join(folder, legacy + '.vtt')))
    const prefix = legacyReady ? legacy : timestamped
    const file = path.join(folder, prefix + ext)
    const vtt = path.join(folder, prefix + '.vtt')
    if (download) {
      if (vod && replace) {
        await downloadVodEventClip(root, id, folder, legacyReady)
      } else if (vod && !(await exists(file) && await exists(vtt))) {
        await clearPartialClip(folder, timestamped)
        await clearPartialClip(folder, legacy)
        const candidates = [
          path.join(root, 'downloaded-clips', legacy),
          ...projects.filter(other => other.projectID !== projectID && other.referencedEvents.includes(id))
            .flatMap(other => [timestamped, legacy].map(name => path.join(root, 'shortformVideos', other.projectID, name))),
        ]
        for (const cache of candidates) {
          if (await exists(cache + ext) && await exists(cache + '.vtt')) {
            await copyMedia(cache + ext, file)
            await copyMedia(cache + '.vtt', vtt)
            break
          }
        }
        if (!await exists(file) || !await exists(vtt)) await downloadVodEventClip(root, id, folder)
      } else if (!vod && source) {
        if (replace || !await exists(file)) await copyMedia(source, file)
        const sidecar = source.slice(0, -ext.length) + '.vtt'
        if ((replace || !await exists(vtt)) && await exists(sidecar)) await copyMedia(sidecar, vtt)
      }
    }
    if (await exists(file) && (!vod || await exists(vtt))) {
      const sourceVod = event.vodId ? vodsById.get(event.vodId) : undefined
      const vodUrl = sourceVod?.videoURL ||
        (event.vodId && VOD_ID_PATTERN.test(event.vodId) ? 'https://www.youtube.com/watch?v=' + event.vodId : undefined)
      const date = event.datetime || 'unknown'
      dates.push(date)
      clips.push({
        file,
        date,
        vodUrl,
        vodTitle: sourceVod?.vodTitle || undefined,
        vodStart: event.starttime || undefined,
        vodEnd: event.endtime || undefined,
      })
      ready.push(id)
    }
  }
  const briefPath = path.join(folder, 'EDITBRIEF.md')
  let brief = await exists(briefPath) ? await readFile(briefPath, 'utf8') : ''
  const signature = createHash('sha256').update(JSON.stringify([ready, dates, project.projectName, project.creativeDirection])).digest('hex')
  // Workers started before group names became prompt context can still finish using the earlier signature.
  const legacySignature = createHash('sha256').update(JSON.stringify([ready, dates, project.creativeDirection])).digest('hex')
  const marker = '<!-- group ' + signature + ' '
  if (action === 'generate') {
    if (!clips.length || clips.length !== project.referencedEvents.length) throw new Error('Prepare every referenced video first.')
    const key = await getGeminiApiKey(root)
    if (!key) throw new Error('Configure a Gemini key in Settings.')
    const result = await generateBrief(key, project, clips)
    if (brief) {
      const history = path.join(folder, 'history')
      await mkdir(history, { recursive: true })
      await copyFile(briefPath, path.join(history, 'EDITBRIEF-' + Date.now() + '.md'))
    }
    brief = marker + result.count + ' -->' + '\n' + result.markdown
    const temp = briefPath + '.' + randomUUID()
    await writeFile(temp, brief)
    await rename(temp, briefPath)
  }
  const header = /^<!-- group ([a-f0-9]{64}) ([0-3]) -->/.exec(brief)
  const briefCount = header ? Number(header[2]) : null
  const current = !!header && (header[1] === signature || header[1] === legacySignature) &&
    ready.length === project.referencedEvents.length
  return { ready, folder, current, briefCount,
    brief: brief.replace(/^<!-- .* -->\n/, '') }
}
