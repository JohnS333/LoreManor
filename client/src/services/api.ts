import type {
  ApiHealth,
  FetchChannelVodsResponse,
  FetchVodEventsResponse,
  LoreEvent,
  PersistedData,
  PersistenceCollection,
  SavePersistenceRequest,
  SavePersistenceResponse,
  Vod,
} from '../../../shared/types/api'

export async function getApiHealth(): Promise<ApiHealth> {
  const response = await fetch('/api/health')

  if (!response.ok) {
    throw new Error(`API request failed with status ${response.status}`)
  }

  return response.json() as Promise<ApiHealth>
}

export async function loadChannels(projectDirectory: string): Promise<PersistedData['channels']> {
  const query = new URLSearchParams({ projectDirectory })
  const response = await fetch(`/api/persistence/channels?${query}`)

  if (!response.ok) {
    const result = await response.json().catch(() => null) as { error?: unknown } | null
    const message = typeof result?.error === 'string' ? result.error : `API request failed with status ${response.status}`
    throw new Error(message)
  }

  return response.json() as Promise<PersistedData['channels']>
}

export async function loadVods(projectDirectory: string): Promise<PersistedData['vods']> {
  const query = new URLSearchParams({ projectDirectory })
  const response = await fetch(`/api/persistence/vods?${query}`)

  if (!response.ok) {
    const result = await response.json().catch(() => null) as { error?: unknown } | null
    const message = typeof result?.error === 'string' ? result.error : `API request failed with status ${response.status}`
    throw new Error(message)
  }

  return response.json() as Promise<PersistedData['vods']>
}

export async function loadEvents(projectDirectory: string): Promise<PersistedData['events']> {
  const query = new URLSearchParams({ projectDirectory })
  const response = await fetch(`/api/persistence/events?${query}`)

  if (!response.ok) {
    const result = await response.json().catch(() => null) as { error?: unknown } | null
    const message = typeof result?.error === 'string' ? result.error : `API request failed with status ${response.status}`
    throw new Error(message)
  }

  return response.json() as Promise<PersistedData['events']>
}

export async function loadProjects(projectDirectory: string): Promise<PersistedData['projects']> {
  const query = new URLSearchParams({ projectDirectory })
  const response = await fetch(`/api/persistence/projects?${query}`)

  if (!response.ok) {
    const result = await response.json().catch(() => null) as { error?: unknown } | null
    const message = typeof result?.error === 'string' ? result.error : `API request failed with status ${response.status}`
    throw new Error(message)
  }

  return response.json() as Promise<PersistedData['projects']>
}

export async function fetchChannelVods(
  projectDirectory: string,
  channelURL: string,
): Promise<FetchChannelVodsResponse> {
  const response = await fetch('/api/vods/fetch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ projectDirectory, channelURL }),
  })

  if (!response.ok) {
    const result = await response.json().catch(() => null) as { error?: unknown } | null
    const message = typeof result?.error === 'string' ? result.error : `API request failed with status ${response.status}`
    throw new Error(message)
  }

  return response.json() as Promise<FetchChannelVodsResponse>
}

export type PendingJob = {
  id: string
  action: 'clip' | 'extract' | 'download' | 'redownload' | 'generate'
  projectID?: string
  videoID?: string
  eventID?: string
  attempt: number
  retryAt: number | null
}

export async function pendingJobs(projectDirectory: string): Promise<PendingJob[]> {
  const response = await fetch('/api/prompts?' + new URLSearchParams({ projectDirectory }), { cache: 'no-store' })
  if (!response.ok) throw new Error('Could not check pending work.')
  return response.json()
}

export function reconnect(job: PendingJob, report?: (message: string) => void) {
  return waitForPrompt(Response.json(job, { status: 202 }), report)
}

export async function waitForPrompt(response: Response, report?: (message: string) => void) {
  while (response.status === 202) {
    const { id, retryAt, attempt } = await response.json()
    const time = retryAt && new Date(retryAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    const remaining = retryAt - Date.now()
    if (attempt) report?.(remaining > 0 ? 'High demand · Retry ' + attempt + ' at ' + time : 'Retrying…')
    await new Promise(resolve => setTimeout(resolve, remaining > 0 ? Math.min(remaining, 30000) : 3000))
    for (;;) {
      try {
        const next = await fetch('/api/prompts/' + encodeURIComponent(id), { cache: 'no-store' })
        if (next.status >= 500 && !next.headers.get('content-type')?.includes('application/json')) {
          throw new Error('API restarting')
        }
        response = next
        if (!attempt) report?.('')
        break
      } catch {
        // Reconnect to the same job without submitting another prompt.
        report?.('Reconnecting…')
        await new Promise(resolve => setTimeout(resolve, 5000))
      }
    }
  }
  return response
}

export async function fetchVodEvents(
  projectDirectory: string,
  vod: Vod,
  report?: (message: string) => void,
): Promise<{ events: FetchVodEventsResponse; transcriptReused: boolean }> {
  const response = await waitForPrompt(await fetch('/api/events/fetch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ projectDirectory, vod }),
  }), report)

  if (!response.ok) {
    const result = await response.json().catch(() => null) as { error?: unknown } | null
    const message = typeof result?.error === 'string' ? result.error : `API request failed with status ${response.status}`
    throw new Error(message)
  }

  const events = await response.json() as FetchVodEventsResponse
  return {
    events,
    transcriptReused: response.headers.get('X-Transcript-Reused') === 'true',
  }
}

export async function loadDownloadedClipEventIDs(projectDirectory: string): Promise<string[]> {
  const query = new URLSearchParams({ projectDirectory })
  const response = await fetch(`/api/clips/downloaded?${query}`)

  if (!response.ok) {
    const result = await response.json().catch(() => null) as { error?: unknown } | null
    const message = typeof result?.error === 'string' ? result.error : `API request failed with status ${response.status}`
    throw new Error(message)
  }

  const eventIDs: unknown = await response.json()
  if (!Array.isArray(eventIDs) || !eventIDs.every((eventID) => typeof eventID === 'string')) {
    throw new Error('The server returned an invalid downloaded-clips list.')
  }
  return eventIDs
}

export async function downloadVodEventClip(projectDirectory: string, eventID: string): Promise<void> {
  const response = await waitForPrompt(await fetch('/api/clips/download', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ projectDirectory, eventID }),
  }))

  if (!response.ok) {
    const result = await response.json().catch(() => null) as { error?: unknown } | null
    const message = typeof result?.error === 'string' ? result.error : `API request failed with status ${response.status}`
    throw new Error(message)
  }
}

export async function getGeminiApiKeyStatus(projectDirectory: string): Promise<boolean> {
  const query = new URLSearchParams({ projectDirectory })
  const response = await fetch(`/api/settings/gemini-api-key?${query}`)

  if (!response.ok) {
    const result = await response.json().catch(() => null) as { error?: unknown } | null
    const message = typeof result?.error === 'string' ? result.error : `API request failed with status ${response.status}`
    throw new Error(message)
  }

  const result = await response.json() as { configured?: unknown }
  if (typeof result.configured !== 'boolean') throw new Error('The server returned an invalid Gemini API key status.')
  return result.configured
}

export async function saveGeminiApiKey(projectDirectory: string, apiKey: string): Promise<void> {
  const response = await fetch('/api/settings/gemini-api-key', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ projectDirectory, apiKey }),
  })

  if (!response.ok) {
    const result = await response.json().catch(() => null) as { error?: unknown } | null
    const message = typeof result?.error === 'string' ? result.error : `API request failed with status ${response.status}`
    throw new Error(message)
  }
}

export async function removeGeminiApiKey(projectDirectory: string): Promise<void> {
  const query = new URLSearchParams({ projectDirectory })
  const response = await fetch(`/api/settings/gemini-api-key?${query}`, { method: 'DELETE' })

  if (!response.ok) {
    const result = await response.json().catch(() => null) as { error?: unknown } | null
    const message = typeof result?.error === 'string' ? result.error : `API request failed with status ${response.status}`
    throw new Error(message)
  }
}

export async function savePersistenceCollection<K extends PersistenceCollection>(
  collection: K,
  projectDirectory: string,
  data: PersistedData[K],
): Promise<SavePersistenceResponse> {
  const body: SavePersistenceRequest<K> = { projectDirectory, data }
  const response = await fetch(`/api/persistence/${collection}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })

  if (!response.ok) {
    const result = await response.json().catch(() => null) as { error?: unknown } | null
    const message = typeof result?.error === 'string' ? result.error : `API request failed with status ${response.status}`
    throw new Error(message)
  }

  return response.json() as Promise<SavePersistenceResponse>
}

export async function attachManualEventImage(
  projectDirectory: string,
  eventID: string,
  image: Blob,
): Promise<{ filepath: string; events: LoreEvent[] }> {
  const query = new URLSearchParams({ projectDirectory, eventID })
  const response = await fetch(`/api/media/manual-event-image?${query}`, {
    method: 'POST',
    headers: { 'Content-Type': image.type },
    body: image,
  })

  if (!response.ok) {
    const result = await response.json().catch(() => null) as { error?: unknown } | null
    const message = typeof result?.error === 'string' ? result.error : `API request failed with status ${response.status}`
    throw new Error(message)
  }

  return response.json() as Promise<{ filepath: string; events: LoreEvent[] }>
}

export async function uploadManualEventImage(
  projectDirectory: string,
  image: Blob,
): Promise<{ filepath: string }> {
  const query = new URLSearchParams({ projectDirectory })
  const response = await fetch(`/api/media/manual-event-image?${query}`, {
    method: 'POST',
    headers: { 'Content-Type': image.type },
    body: image,
  })

  if (!response.ok) {
    const result = await response.json().catch(() => null) as { error?: unknown } | null
    const message = typeof result?.error === 'string' ? result.error : `API request failed with status ${response.status}`
    throw new Error(message)
  }

  return response.json() as Promise<{ filepath: string }>
}

export const saveChannels = (projectDirectory: string, data: PersistedData['channels']) =>
  savePersistenceCollection('channels', projectDirectory, data)

export const saveVods = (projectDirectory: string, data: PersistedData['vods']) =>
  savePersistenceCollection('vods', projectDirectory, data)

export const saveEvents = (projectDirectory: string, data: PersistedData['events']) =>
  savePersistenceCollection('events', projectDirectory, data)

export const saveAllocationTracks = (projectDirectory: string, data: PersistedData['allocationTracks']) =>
  savePersistenceCollection('allocationTracks', projectDirectory, data)

export const saveProjects = (projectDirectory: string, data: PersistedData['projects']) =>
  savePersistenceCollection('projects', projectDirectory, data)
