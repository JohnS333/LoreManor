import { useCallback, useEffect, useState, type DragEvent } from 'react'
import type { LoreEvent, ShortDetails, ShortformProject as Project, Vod } from '../../shared/types/api'
import { pendingJobs, reconnect, savePersistenceCollection, readQueue, startJob } from './services/api'
import './Shorts.css'
import { getEventDurationLabel } from './eventDuration'

async function json<T>(response: Response): Promise<T> {
  const data = await response.json()
  if (!response.ok) throw new Error(data.error || 'Request failed')
  return data
}

function stage(p: Project, info?: ShortDetails) {
  if (p.status !== 'Auto') return p.status
  if (info?.current) return info.briefCount ? info.briefCount + (info.briefCount === 1 ? ' brief ready' : ' briefs ready') : 'No viable story'
  return info?.ready.length && info.ready.length === p.referencedEvents.length ? 'Footage ready' : 'Idea'
}

type Job = { status?: string, action: 'download' | 'generate', eventID?: string }
type Props = { visible: boolean, projectDirectory: string, events: LoreEvent[], vods: Vod[] }

export function Shorts({ visible, projectDirectory, events, vods }: Props) {
  const [projects, setProjects] = useState<Project[]>([])
  const [details, setDetails] = useState<Record<string, ShortDetails>>({})
  const [selected, select] = useState('')
  const [checked, check] = useState<string[]>([])
  const [busy, setBusy] = useState('Loading groups…')
  const [error, setError] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [jobs, setJobs] = useState<Record<string, Job | undefined>>({})
  const [failures, setFailures] = useState<Record<string, string>>({})
  const job = jobs[selected]
  const active = projects.find(p => p.projectID === selected)
  const info = details[selected]
  const eligible = events.filter(e => e.shortsViable === true)

  const request = useCallback(async (projectID: string, action = 'details', eventID?: string, report?: (message: string) => void) => {
    const body = { projectDirectory, projectID, eventID }
    const url = '/api/shorts/' + action
    if (action !== 'details') return json<ShortDetails>(await startJob(url, body, report))
    return json<ShortDetails>(await readQueue(url, report, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }))
  }, [projectDirectory])

  useEffect(() => {
    let cancelled = false
    if (!projectDirectory) return
    async function load() {
      const report = (message: string) => { if (!cancelled) setBusy(message) }
      const list = await json<Project[]>(await readQueue('/api/persistence/shortformProjects?' + new URLSearchParams({ projectDirectory }), report))
      const pending = await pendingJobs(projectDirectory, report)
      if (cancelled) return
      setProjects(list)
      select(pending.find(item => item.projectID)?.projectID || list[0]?.projectID || '')
      setLoaded(true)
      for (const p of list) {
        if (cancelled) return
        const detail = await request(p.projectID, 'details', undefined, report)
        if (cancelled) return
        setDetails(prev => ({ ...prev, [p.projectID]: detail }))
        const item = pending.find(j => j.projectID === p.projectID)
        if (!item) continue
        const group = p.projectID
        const restored: Job = { action: item.action === 'generate' ? 'generate' : 'download', eventID: item.eventID }
        setJobs(prev => ({ ...prev, [group]: restored }))
        void reconnect(item, status => {
          if (!cancelled) setJobs(prev => ({ ...prev, [group]: { ...restored, status } }))
        }).then(json<ShortDetails>).then(result => {
          if (!cancelled) setDetails(prev => ({ ...prev, [group]: result }))
        }).catch(error => {
          if (!cancelled) setFailures(prev => ({ ...prev, [group]: String(error) }))
        }).finally(() => {
          if (!cancelled) setJobs(prev => ({ ...prev, [group]: undefined }))
        })
      }
    }
    void load().catch(e => { if (!cancelled) setError(e.message) })
      .finally(() => { if (!cancelled) setBusy('') })
    return () => { cancelled = true }
  }, [projectDirectory, request])

  async function run(label: string, task: () => Promise<void>) {
    if (busy || !loaded) return
    setBusy(label)
    setError('')
    try { await task() }
    catch (e) { setError(String(e)) }
    finally { setBusy('') }
  }

  function save(p: Project, create = false) {
    if (jobs[p.projectID]) return
    void run('Saving…', async () => {
      const list = create ? [p, ...projects] : projects.map(old => old.projectID === p.projectID ? p : old)
      await savePersistenceCollection('shortformProjects', projectDirectory, list)
      setProjects(list)
      select(p.projectID)
      check([])
      const detail = await request(p.projectID)
      setDetails(prev => ({ ...prev, [p.projectID]: detail }))
    })
  }

  function deleteGroup(group: Project) {
    if (!window.confirm(`Delete the group “${group.projectName}”? All events, other groups, and files in shortformVideos/${group.projectID}/ will be kept.`)) return
    void run('Deleting group…', async () => {
      const remaining = projects.filter(p => p.projectID !== group.projectID)
      await savePersistenceCollection('shortformProjects', projectDirectory, remaining)
      setProjects(remaining)
      setDetails(previous => {
        const next = { ...previous }
        delete next[group.projectID]
        return next
      })
      select(remaining[0]?.projectID ?? '')
    })
  }

  async function openGroupFolder(group: Project) {
    setError('')
    try {
      const response = await fetch('/api/shorts/open-folder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectDirectory, projectID: group.projectID }),
      })
      if (!response.ok) {
        const result = await response.json().catch(() => null)
        throw new Error(result?.error || 'Could not open the group folder.')
      }
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not open the group folder.')
    }
  }

  function create(ids: string[]) {
    const name = window.prompt('Name your event group', 'Group ' + (projects.length + 1))?.trim()
    if (!name) return
    let projectID = crypto.randomUUID().slice(0, 8)
    while (projects.some(p => p.projectID === projectID)) projectID = crypto.randomUUID().slice(0, 8)
    save({ projectID, projectName: name,
      referencedEvents: ids, creativeDirection: '', status: 'Auto' }, true)
  }

  function add(p: Project, ids: string[]) {
    save({ ...p, referencedEvents: [...new Set([...p.referencedEvents, ...ids])] })
  }

  function drop(e: DragEvent, p?: Project) {
    e.preventDefault()
    const id = e.dataTransfer.getData('text/plain')
    if (!eligible.some(item => item.eventID === id)) return
    const ids = checked.includes(id) ? checked : [id]
    if (p) add(p, ids)
    else create(ids)
  }

  async function process(action: Job['action'], eventID?: string) {
    const group = selected
    if (job || busy || !loaded || (action === 'generate' && !complete)) return
    setJobs(prev => ({ ...prev, [group]: { action, eventID } }))
    setFailures(prev => ({ ...prev, [group]: '' }))
    let polling = action === 'download' && !eventID
    let timer: number | undefined
    async function refreshProgress() {
      const detail = await request(group).catch(() => undefined)
      if (!polling) return
      if (detail) setDetails(prev => ({ ...prev, [group]: detail }))
      timer = window.setTimeout(refreshProgress, 2500)
    }
    if (polling) timer = window.setTimeout(refreshProgress, 2500)
    try {
      const replace = action === 'download' && eventID && info?.ready.includes(eventID)
      const detail = await request(group, replace ? 'redownload' : action, eventID, status => {
        setJobs(prev => ({ ...prev, [group]: { action, eventID, status } }))
      })
      setDetails(prev => ({ ...prev, [group]: detail }))
    } catch (error) {
      setFailures(prev => ({ ...prev, [group]: String(error) }))
      // A batch can fail after some clips have finished.
      const detail = await request(group).catch(() => undefined)
      setDetails(prev => ({ ...prev, [group]: detail ?? { ...prev[group], ready: [], current: false } }))
    } finally {
      polling = false
      window.clearTimeout(timer)
      setJobs(prev => ({ ...prev, [group]: undefined }))
    }
  }

  if (!visible) return null
  if (!projectDirectory) return <p>Choose a project in Settings.</p>
  const refs = events.filter(e => active?.referencedEvents.includes(e.eventID)).reverse()
  const missing = active?.referencedEvents.filter(id => !events.some(e => e.eventID === id)) || []
  const complete = !!refs.length && !missing.length && refs.every(e => info?.ready.includes(e.eventID))
  return <div className="shorts">
    <section>
      <h2>Eligible events <small>{eligible.length}</small></h2>
      {checked.length > 0 && <div className="short-actions">
        <button onClick={() => create(checked)}>Create from {checked.length}</button>
        {active && <button disabled={!!job} onClick={() => add(active, checked)}>Add to selected</button>}
      </div>}
      {!eligible.length && <p>Mark events with the Shorts icon on the Events page.</p>}
      {eligible.map(e => {
        const id = e.eventID
        const thumb = vods.find(v => v.videoID === e.vodId)?.thumbnailURL
        const uses = projects.filter(p => p.referencedEvents.includes(id)).length
        const duration = getEventDurationLabel(e)
        return <label key={id} className="short-event" data-grouped={uses > 0} draggable onDragStart={ev => ev.dataTransfer.setData('text/plain', id)}>
          <input type="checkbox" checked={checked.includes(id)} onChange={ev =>
            check(ev.target.checked ? [...checked, id] : checked.filter(i => i !== id))}/>
          <span><small>{e.datetime ? new Date(e.datetime).toLocaleString() : e.sourceType}
            {duration && <> · <strong>{duration}</strong></>} · {uses} {uses === 1 ? 'group' : 'groups'}</small>
            {e.description || e.filepath || id}</span>
          {thumb && <img src={thumb} alt=""/>}
        </label>
      })}
    </section>
    <section>
      <h2>Event groups <small>{projects.length}</small></h2>
      <button className="short-new" disabled={!loaded || !!busy} onDragOver={e => e.preventDefault()}
        onDrop={e => drop(e)} onClick={() => create(checked)}>+ New group · drop events here</button>
      {projects.map(p => <button key={p.projectID} className="short-row" aria-pressed={selected === p.projectID}
        data-stage={p.status !== 'Auto' ? p.status :
          details[p.projectID]?.current && details[p.projectID]?.briefCount ? 'Ready' : undefined}
        onDragOver={e => e.preventDefault()} onDrop={e => drop(e, p)} onClick={() => select(p.projectID)}>
        {p.projectName}<small>{jobs[p.projectID]?.action === 'download' ? 'Downloading…' : jobs[p.projectID] ? jobs[p.projectID]?.status || 'Generating…' : stage(p, details[p.projectID])} · {p.referencedEvents.length} events</small>
      </button>)}
    </section>
    <section>
      {busy && <p role="status">{busy}</p>}
      {error && <p role="alert">{error}</p>}
      {failures[selected] && <p role="alert">{failures[selected]}</p>}
      {!active && !busy && <><h2>Group related events</h2><p>Drag an event onto New group or select several events to combine them.</p></>}
      {active && <div key={selected}>
        <h2>{active.projectName}</h2>
        <div className="short-actions">
          <button disabled={!!busy || !!job} onClick={() => {
            const name = window.prompt('Rename group', active.projectName)?.trim()
            if (name) save({ ...active, projectName: name })
          }}>Rename</button>
          <select disabled={!!busy || !!job} aria-label="Production status" value={active.status} onChange={e => save({ ...active, status: e.target.value as Project['status'] })}>
            <option value="Auto">Automatic</option><option>Editing</option><option>Published</option>
          </select>
          <button type="button" title={info?.folder} onClick={() => void openGroupFolder(active)}>Open file location</button>
          <button type="button" disabled={!!busy || !!job} className="short-delete" onClick={() => deleteGroup(active)}>Delete group</button>
        </div>
        <fieldset disabled={!!busy || !!job}>
          <h3>Group footage · {info?.ready.length || 0}/{active.referencedEvents.length}</h3>
          {!active.referencedEvents.length && <p>Drag events onto this group in the middle column.</p>}
          {[...refs.map(e => e.eventID), ...missing].map(id => {
            const event = refs.find(e => e.eventID === id)
            const ready = info?.ready.includes(id)
            const downloading = job?.action === 'download' && (job.eventID === id || (!job.eventID && !ready))
            return <div key={id} className="short-source" data-ready={ready && !downloading}>
              <span>{event ? event.description || id : 'Missing event · ' + id}</span>
              {event && <button disabled={!!job} onClick={() => void process('download', id)}>
                {downloading ? 'Downloading…' : event.sourceType === 'VOD'
                  ? ready ? 'Redownload' : 'Download'
                  : ready ? 'Copy again' : 'Copy video'}
              </button>}
              <button aria-label="Remove reference" onClick={() => save({ ...active, referencedEvents: active.referencedEvents.filter(i => i !== id) })}>×</button>
            </div>
          })}
          {!!refs.length && <button disabled={!!job} onClick={() => void process('download')}>{job?.action === 'download' && !job.eventID ? 'Downloading…' : 'Download all'}</button>}
          <h3>Creative direction</h3>
          <form onSubmit={e => {
            e.preventDefault()
            save({ ...active, creativeDirection: String(new FormData(e.currentTarget).get('direction')) })
          }}>
            <textarea name="direction" aria-label="Creative direction" placeholder="Optional focus, tone or constraints" defaultValue={active.creativeDirection}/>
            <button>Save direction</button>
          </form>
          <h3>Group briefs{info?.current && ` · ${info.briefCount} of 3`}</h3>
          <p>Gemini uses the group name as context and can choose its own story and title. Send prepared videos, audio, captions and saved direction to Gemini 4 Hydrogen Standard with medium thinking at 2 fps, low resolution. The whole group can yield 0–3 distinct Shorts.</p>
          <button className="short-generate" disabled={!complete || !!job} onClick={() => void process('generate')}>{job?.action === 'generate' ? job.status || 'Generating…' : info?.brief ? 'Regenerate group briefs' : 'Generate group briefs'}</button>
          {info?.brief && <>
            {!info.current && <p>{info.briefCount === null
              ? 'Earlier per-event output. Regenerate to plan this group together.'
              : 'The group has changed. These results are from an earlier version.'}</p>}
            {info.briefCount === 0 && <h3>No viable story found</h3>}
            {info.briefCount ? info.brief.split(/\n\n---\n\n(?=# Short [1-3] — )/).map((section, index) => {
              const [heading, ...body] = section.split('\n')
              return <details key={index} open={info.briefCount === 1}>
                <summary>{heading.replace(/^# /, '')}</summary>
                <pre>{body.join('\n').trim()}</pre>
              </details>
            }) : <pre>{info.brief}</pre>}
          </>}
        </fieldset>
      </div>}
    </section>
  </div>
}
