import { currentJob } from './jobs.js'
import type { ShortformProject } from '../../../shared/types/api.js'
import { openAsBlob } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readGeminiText, type RetryReporter } from './eventExtraction.js'

const api = 'https://generativelanguage.googleapis.com'
const PROMPT_PATH = fileURLToPath(new URL('../prompts/shortBrief.txt', import.meta.url))

export type ShortClipContext = {
  file: string
  date: string
  vodUrl?: string
  vodTitle?: string
  vodStart?: string
  vodEnd?: string
}

async function checked(response: Response) {
  if (!response.ok) throw new Error('Gemini file operation failed (HTTP ' + response.status + ').')
  return response
}

function clipHeader(clip: ShortClipContext, index: number, total: number) {
  const name = path.basename(clip.file)
  const vodTitle = clip.vodTitle ? ' | VOD title: ' + JSON.stringify(clip.vodTitle) : ''
  const vodWindow = clip.vodStart || clip.vodEnd
    ? ' | Clip VOD window: ' + (clip.vodStart || 'unknown') + ' - ' + (clip.vodEnd || 'unknown')
    : ''
  const sourceLine = clip.vodUrl
    ? 'Source VOD: ' + clip.vodUrl + vodTitle + vodWindow
    : 'Source VOD: unavailable (manual/unlinked clip)'
  return 'Clip ' + (index + 1) + ' of ' + total + ' | Event time: ' + clip.date + '\n' + sourceLine + '\n' + name
}

export async function generateBrief(
  key: string,
  project: Pick<ShortformProject, 'projectName' | 'creativeDirection'>,
  clips: ShortClipContext[],
  retry?: RetryReporter,
) {
  const instructions = (await readFile(PROMPT_PATH, 'utf8')).trim()
  const headers = { 'x-goog-api-key': key }
  const uploaded: string[] = []
  const input: object[] = [{
    type: 'text',
    text: instructions + '\n\nEvent group name (context only): ' + JSON.stringify(project.projectName) +
      '\nCreative direction: ' + project.creativeDirection,
  }]
  try {
    for (const [index, clip] of (currentJob?.answer ? [] : clips).entries()) {
      const file = clip.file
      const name = path.basename(file)
      const mime = file.endsWith('.mov') ? 'video/quicktime' : file.endsWith('.webm') ? 'video/webm' : 'video/mp4'
      const blob = await openAsBlob(file)
      const start = await checked(await fetch(api + '/upload/v1beta/files', {
        method: 'POST', headers: { ...headers, 'Content-Type': 'application/json',
          'X-Goog-Upload-Protocol': 'resumable', 'X-Goog-Upload-Command': 'start',
          'X-Goog-Upload-Header-Content-Length': String(blob.size), 'X-Goog-Upload-Header-Content-Type': mime },
        body: JSON.stringify({ file: { display_name: name } }),
      }))
      const url = start.headers.get('x-goog-upload-url')
      if (!url) throw new Error('Missing Gemini upload URL.')
      const result = await checked(await fetch(url, { method: 'POST', body: blob,
        headers: { 'X-Goog-Upload-Offset': '0', 'X-Goog-Upload-Command': 'upload, finalize' } }))
      let { file: remote } = await result.json()
      uploaded.push(remote.name)
      for (let i = 0; remote.state === 'PROCESSING' && i < 180; i++) {
        await wait(5000)
        remote = await (await checked(await fetch(api + '/v1beta/' + remote.name, { headers }))).json()
      }
      if (remote.state !== 'ACTIVE') throw new Error('Gemini could not process ' + name)
      const captions = await readFile(file.replace(/\.[^.]+$/, '.vtt'), 'utf8').catch(error => {
        if (error.code === 'ENOENT') return 'No captions available.'
        throw error
      })
      input.push({ type: 'text', text: clipHeader(clip, index, clips.length) + '\n' + captions },
        { type: 'video', uri: remote.uri, mime_type: mime, resolution: 'low',
          processing: { type: 'static', fps: 2, content_layers: ['frames', 'audio'] } })
    }
    const raw = await readGeminiText(input, key, console.info, 'gemini-4-hydrogen', 'high', retry, 'flex')
    const { briefs, reason } = JSON.parse(raw)
    if (!Array.isArray(briefs) || briefs.length > 3) throw new Error('Expected 0–3 briefs for the entire group.')
    if (!briefs.length) {
      if (typeof reason !== 'string' || !reason.trim()) throw new Error('Missing reason for zero briefs.')
      return { count: 0, markdown: reason.trim() }
    }
    const names = new Set(clips.map(clip => path.basename(clip.file)))
    const titles = new Set<string>()
    const cuts = new Set<string>()
    const markdown = briefs.map((item, index) => {
      if (typeof item?.title !== 'string' || !item.title.trim() || /[\r\n]/.test(item.title) ||
        typeof item.markdown !== 'string' || !item.markdown.trim() ||
        !Array.isArray(item.files) || !item.files.length ||
        item.files.some((file: string) => !names.has(file))) {
        throw new Error('Invalid short or unknown footage in project briefs.')
      }
      const title = item.title.trim().toLowerCase()
      const cut = item.markdown.trim().toLowerCase()
      if (titles.has(title) || cuts.has(cut)) throw new Error('Duplicate short in project briefs.')
      titles.add(title)
      cuts.add(cut)
      return '# Short ' + (index + 1) + ' — ' + item.title.trim() + '\n\nFootage: ' +
        item.files.join(', ') + '\n\n' + item.markdown.trim()
    }).join('\n\n---\n\n')
    return { count: briefs.length, markdown }
  } finally {
    await Promise.allSettled(uploaded.map(name => fetch(api + '/v1beta/' + name, { method: 'DELETE', headers })))
  }
}
