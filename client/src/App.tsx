import { pendingJobs, reconnect } from './services/api'
import { getEventDurationLabel, parseTimestampSeconds } from './eventDuration'
import { Shorts } from './Shorts'
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent as ReactClipboardEvent, type DragEvent as ReactDragEvent, type FormEvent, type PointerEvent, type RefObject } from 'react'
import type { Channel, EventSourceType, LoreEvent, VideoProject, Vod } from '../../shared/types/api'
import { attachManualEventImage, downloadVodEventClip, fetchChannelVods, fetchVodEvents, getGeminiApiKeyStatus, loadChannels, loadDownloadedClipEventIDs, loadEvents, loadProjects, loadVods, removeGeminiApiKey, saveChannels, saveEvents, saveGeminiApiKey as persistGeminiApiKey, saveProjects, saveVods, uploadManualEventImage } from './services/api'
import './App.css'

const PROJECT_DIRECTORY_STORAGE_KEY = 'loreManor.projectDirectory'
const DEFAULT_PROJECT_DIRECTORY = 'OneDrive\\Minecraft Stuff\\Youtubing\\LoreManor\\GLMC'
const GEMINI_API_KEY_STORAGE_KEY = 'loreManor.geminiApiKey'
const EVENT_LANES = ['Devlog', 'Story'] as const
const EVENT_SPANS = {
  story: ['Story'],
  devlog: ['Devlog'],
  both: EVENT_LANES,
} as const

type EventSpan = keyof typeof EVENT_SPANS
type ResizeEdge = 'left' | 'right'

const getEventSpan = (event: LoreEvent): EventSpan => {
  const story = event.allocatedTracks.includes('Story')
  const devlog = event.allocatedTracks.includes('Devlog')
  return story ? (devlog ? 'both' : 'story') : 'devlog'
}

const ensureEventAllocation = (event: LoreEvent): LoreEvent => {
  if (event.allocatedTracks.includes('Story') || event.allocatedTracks.includes('Devlog')) return event
  return { ...event, allocatedTracks: [...event.allocatedTracks, 'Devlog'] }
}

const normalizeEventAllocations = (events: LoreEvent[]) => events.map(ensureEventAllocation)

const getStoredProjectDirectory = () => localStorage.getItem(PROJECT_DIRECTORY_STORAGE_KEY) ?? DEFAULT_PROJECT_DIRECTORY
const getStoredGeminiApiKey = () => localStorage.getItem(GEMINI_API_KEY_STORAGE_KEY) ?? ''
const getProjectName = (directory: string) => directory.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || directory

const getVodColor = (videoID: string) => {
  let hash = 0
  for (const character of videoID) hash = (Math.imul(hash, 31) + character.charCodeAt(0)) >>> 0
  return `hsl(${hash % 360} 65% 68%)`
}

const getVodEventDatetime = (vod: Vod, starttime: string) => {
  const vodTimestamp = Date.parse(vod.datetime)
  const startSeconds = parseTimestampSeconds(starttime)
  if (!Number.isFinite(vodTimestamp) || startSeconds === null) return null
  const eventTimestamp = new Date(vodTimestamp + Math.round(startSeconds * 1000))
  return Number.isFinite(eventTimestamp.getTime()) ? eventTimestamp.toISOString() : null
}

const getTimestampedVideoUrl = (videoURL: string, timestamp: string) => {
  const seconds = parseTimestampSeconds(timestamp)
  if (seconds === null) return videoURL

  try {
    const url = new URL(videoURL)
    url.searchParams.set('t', String(Math.floor(seconds)))
    return url.toString()
  } catch {
    return videoURL
  }
}

const getMediaKind = (filepath: string) => {
  if (/\.(apng|avif|bmp|gif|jpe?g|png|webp)$/i.test(filepath)) return 'image'
  if (/\.(avi|m4v|mkv|mov|mp4|ogv|webm)$/i.test(filepath)) return 'video'
  return null
}

const isWindowsMediaPath = (filepath: string) =>
  /^OneDrive[\\/]/i.test(filepath) || /^[a-zA-Z]:[\\/]/.test(filepath) || /^\\\\[^\\]+\\[^\\]+/.test(filepath)

const getMediaUrl = (filepath: string, projectDirectory: string) =>
  `/api/media/file?${new URLSearchParams({ filepath, projectDirectory })}`

const getEventDateTimeLabel = (event: LoreEvent) => {
  if (event.datetime && Number.isFinite(Date.parse(event.datetime))) {
    const date = new Date(event.datetime)
    return `${date.toLocaleDateString()} · ${date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
  }
  return `Date unavailable · ${event.starttime || 'Time unavailable'}`
}

const sortEventsNewestFirst = (events: LoreEvent[]) => [...events].sort((first, second) => {
  if (first.datetime === null) return second.datetime === null ? 0 : 1
  if (second.datetime === null) return -1
  return Date.parse(second.datetime) - Date.parse(first.datetime)
})

const sortEventsOldestFirst = (events: LoreEvent[]) => [...events].sort((first, second) => {
  const firstTime = first.datetime ? Date.parse(first.datetime) : NaN
  const secondTime = second.datetime ? Date.parse(second.datetime) : NaN
  if (!Number.isFinite(firstTime)) return Number.isFinite(secondTime) ? 1 : 0
  if (!Number.isFinite(secondTime)) return -1
  return firstTime - secondTime
})

const syncEventProjectAllocations = (events: LoreEvent[], projects: VideoProject[]) => {
  const projectIDsByEvent = new Map<string, string[]>()
  for (const project of projects) {
    for (const eventID of project.eventIDs) {
      projectIDsByEvent.set(eventID, [...(projectIDsByEvent.get(eventID) ?? []), project.projectID])
    }
  }
  return events.map((event) => {
    const projectAllocations = projectIDsByEvent.get(event.eventID) ?? []
    return event.projectAllocations.length === projectAllocations.length &&
      event.projectAllocations.every((projectID, index) => projectID === projectAllocations[index])
      ? event
      : { ...event, projectAllocations }
  })
}

const getLocalDatetimeInputValue = (datetime: string | null) => {
  const timestamp = datetime ? Date.parse(datetime) : NaN
  if (!Number.isFinite(timestamp)) return ''
  const offset = new Date(timestamp).getTimezoneOffset() * 60_000
  return new Date(timestamp - offset).toISOString().slice(0, 16)
}

const computeInsertionDatetime = (above?: LoreEvent, below?: LoreEvent): string => {
  const aboveMs = above?.datetime ? Date.parse(above.datetime) : NaN
  const belowMs = below?.datetime ? Date.parse(below.datetime) : NaN

  if (Number.isFinite(aboveMs) && Number.isFinite(belowMs)) {
    return new Date(Math.round((aboveMs + belowMs) / 2)).toISOString()
  }
  if (Number.isFinite(aboveMs)) {
    return new Date(aboveMs - 60_000).toISOString()
  }
  if (Number.isFinite(belowMs)) {
    return new Date(belowMs + 60_000).toISOString()
  }
  return new Date().toISOString()
}

const isWindowsDirectory = (directory: string) =>
  /^OneDrive(?:[\\/]|$)/i.test(directory) ||
  /^[a-zA-Z]:\\(?:[^<>:"/\\|?*]+\\?)*$/.test(directory) ||
  /^\\\\[^<>:"/\\|?*]+\\[^<>:"/\\|?*]+(?:\\[^<>:"/\\|?*]+)*\\?$/.test(directory)

const getChannelNameFromUrl = (channelURL: string) => {
  try {
    const url = new URL(channelURL)
    const segments = url.pathname.split('/').filter(Boolean).map(decodeURIComponent)
    const handle = segments.find((segment) => segment.startsWith('@'))
    if (handle) return handle

    const channelTypeIndex = segments.findIndex((segment) => ['channel', 'c', 'user'].includes(segment.toLowerCase()))
    if (channelTypeIndex >= 0 && segments[channelTypeIndex + 1]) return segments[channelTypeIndex + 1]

    const routeSuffixes = new Set(['videos', 'streams', 'shorts', 'live', 'featured', 'playlists'])
    return [...segments].reverse().find((segment) => !routeSuffixes.has(segment.toLowerCase())) ?? ''
  } catch {
    return ''
  }
}

type ConnectorPath = { id: string; path: string; color: string }

function ConnectorOverlay({ tracksRef, events, vods, videoProjects, storyboardView, vodsLoading, eventsLoading, dragTarget }: {
  tracksRef: RefObject<HTMLDivElement | null>
  events: LoreEvent[]
  vods: Vod[]
  videoProjects: VideoProject[]
  storyboardView: boolean
  vodsLoading: boolean
  eventsLoading: boolean
  dragTarget: number | undefined
}) {
  const [drawing, setDrawing] = useState({
    width: 0, height: 0, clipTop: 0, clipRight: 0, clipBottom: 0, clipLeft: 0,
    paths: [] as ConnectorPath[],
  })

  useEffect(() => {
    const tracks = tracksRef.current
    if (!tracks) return

    if (storyboardView) {
      const storyboardContent = tracks.querySelector<HTMLElement>('.storyboard-content')
      const sourceScroll = storyboardContent?.querySelector<HTMLElement>('.storyboard-source-row .storyboard-lane-scroll')
      if (!storyboardContent || !sourceScroll) return

      const sourceCards = new Map([...sourceScroll.querySelectorAll<HTMLElement>('[data-storyboard-source-event]')]
        .map((card) => [card.dataset.storyboardSourceEvent ?? '', card]))
      const eventByID = new Map(events.map((event) => [event.eventID, event]))
      const projectCards = new Map<string, HTMLElement[]>()
      for (const card of storyboardContent.querySelectorAll<HTMLElement>('[data-storyboard-project-event]')) {
        const projectID = card.dataset.storyboardProjectId ?? ''
        projectCards.set(projectID, [...(projectCards.get(projectID) ?? []), card])
      }
      const connections = [...projectCards.values()].flatMap((cards) => cards.flatMap((card) => {
        const eventID = card.dataset.storyboardProjectEvent ?? ''
        const source = sourceCards.get(eventID)
        const event = eventByID.get(eventID)
        if (!source || !event) return []
        return [{
          id: `${card.dataset.storyboardProjectId}:${eventID}`,
          source,
          target: card,
          color: event.vodId ? getVodColor(event.vodId) : '#cda978',
        }]
      }))
      const nearbySources = new Set<Element>()
      const nearbyTargets = new Set<Element>()
      let frame: number | null = null
      const updateConnectors = () => {
        frame = null
        const tracksRect = tracks.getBoundingClientRect()
        const contentRect = storyboardContent.getBoundingClientRect()
        const paths: ConnectorPath[] = []
        for (const connection of connections) {
          if (!nearbySources.has(connection.source) || !nearbyTargets.has(connection.target)) continue
          const sourceRect = connection.source.getBoundingClientRect()
          const targetRect = connection.target.getBoundingClientRect()
          const startX = sourceRect.left + sourceRect.width / 2 - tracksRect.left
          const startY = sourceRect.bottom - tracksRect.top
          const endX = targetRect.left + targetRect.width / 2 - tracksRect.left
          const endY = targetRect.top - tracksRect.top
          const curve = Math.max(28, (endY - startY) * 0.45)
          paths.push({
            id: connection.id,
            path: `M ${startX} ${startY} C ${startX} ${startY + curve}, ${endX} ${endY - curve}, ${endX} ${endY}`,
            color: connection.color,
          })
        }
        setDrawing({
          width: tracks.clientWidth,
          height: tracks.clientHeight,
          clipTop: Math.max(0, contentRect.top - tracksRect.top),
          clipRight: Math.max(0, tracksRect.right - contentRect.right),
          clipBottom: Math.max(0, tracksRect.bottom - contentRect.bottom),
          clipLeft: Math.max(0, contentRect.left - tracksRect.left),
          paths,
        })
      }
      const scheduleUpdate = () => {
        if (frame === null) frame = window.requestAnimationFrame(updateConnectors)
      }
      const sourceObserver = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) nearbySources.add(entry.target)
          else nearbySources.delete(entry.target)
        }
        scheduleUpdate()
      }, { root: sourceScroll, rootMargin: '220px' })
      for (const card of sourceCards.values()) sourceObserver.observe(card)

      const targetObservers = [...storyboardContent.querySelectorAll<HTMLElement>('.project-lane')].map((lane) => {
        const observer = new IntersectionObserver((entries) => {
          for (const entry of entries) {
            if (entry.isIntersecting) nearbyTargets.add(entry.target)
            else nearbyTargets.delete(entry.target)
          }
          scheduleUpdate()
        }, { root: lane, rootMargin: '220px' })
        for (const card of lane.querySelectorAll<HTMLElement>('[data-storyboard-project-event]')) {
          observer.observe(card)
        }
        return observer
      })
      const resizeObserver = new ResizeObserver(scheduleUpdate)
      resizeObserver.observe(tracks)
      resizeObserver.observe(storyboardContent)
      resizeObserver.observe(sourceScroll)
      const projectScroll = storyboardContent.querySelector<HTMLElement>('.storyboard-projects')
      if (projectScroll) {
        resizeObserver.observe(projectScroll)
        projectScroll.addEventListener('scroll', scheduleUpdate, { passive: true })
      }
      const projectLanes = [...storyboardContent.querySelectorAll<HTMLElement>('.project-lane')]
      projectLanes.forEach((lane) => {
        resizeObserver.observe(lane)
        lane.addEventListener('scroll', scheduleUpdate, { passive: true })
      })
      sourceScroll.addEventListener('scroll', scheduleUpdate, { passive: true })
      window.addEventListener('resize', scheduleUpdate)
      scheduleUpdate()

      return () => {
        if (frame !== null) window.cancelAnimationFrame(frame)
        sourceObserver.disconnect()
        targetObservers.forEach((observer) => observer.disconnect())
        resizeObserver.disconnect()
        sourceScroll.removeEventListener('scroll', scheduleUpdate)
        projectScroll?.removeEventListener('scroll', scheduleUpdate)
        projectLanes.forEach((lane) => lane.removeEventListener('scroll', scheduleUpdate))
        window.removeEventListener('resize', scheduleUpdate)
      }
    }

    const eventScroll = tracks?.querySelector('.allocation-lanes .event-scroll')
    const vodScroll = tracks?.querySelector('.vod-scroll')
    if (!eventScroll || !vodScroll) return

    const vodCards = new Map([...vodScroll.querySelectorAll<HTMLElement>('[data-connector-vod]')]
      .map((card) => [card.dataset.connectorVod, card]))
    const eventsById = new Map(events.map((event) => [event.eventID, event]))
    const sources = new Map<Element, { id: string; vodCard: HTMLElement; color: string }>()
    for (const card of eventScroll.querySelectorAll<HTMLElement>('[data-connector-event]')) {
      const event = eventsById.get(card.dataset.connectorEvent ?? '')
      if (event?.sourceType !== 'VOD' || !event.vodId) continue
      const vodCard = vodCards.get(event.vodId)
      if (vodCard) sources.set(card, { id: event.eventID, vodCard, color: getVodColor(event.vodId) })
    }

    const nearbyEvents = new Set<Element>()
    const nearbyVods = new Set<Element>()
    let frame: number | null = null
    const updateConnectors = () => {
      frame = null
      const tracksRect = tracks.getBoundingClientRect()
      const eventScrollRect = eventScroll.getBoundingClientRect()
      const vodRects = new Map<Element, DOMRect>()
      const paths: ConnectorPath[] = []
      for (const card of nearbyEvents) {
        const source = sources.get(card)
        if (!source || !nearbyVods.has(source.vodCard)) continue
        const vodRect = vodRects.get(source.vodCard) ?? source.vodCard.getBoundingClientRect()
        vodRects.set(source.vodCard, vodRect)
        const eventRect = card.getBoundingClientRect()
        const startX = vodRect.right - tracksRect.left
        const startY = vodRect.top + vodRect.height / 2 - tracksRect.top
        const endX = eventRect.left - tracksRect.left
        const endY = eventRect.top + eventRect.height / 2 - tracksRect.top
        const curve = Math.max(28, (endX - startX) * 0.45)
        paths.push({
          id: source.id,
          path: `M ${startX} ${startY} C ${startX + curve} ${startY}, ${endX - curve} ${endY}, ${endX} ${endY}`,
          color: source.color,
        })
      }
      setDrawing({
        width: tracks.clientWidth,
        height: tracks.clientHeight,
        clipTop: Math.max(0, eventScrollRect.top - tracksRect.top),
        clipRight: 0,
        clipBottom: Math.max(0, tracksRect.bottom - eventScrollRect.bottom),
        clipLeft: 0,
        paths,
      })
    }
    const scheduleUpdate = () => {
      if (frame === null) frame = window.requestAnimationFrame(updateConnectors)
    }
    const observeNearby = (root: Element, nearby: Set<Element>) => new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) nearby.add(entry.target)
        else nearby.delete(entry.target)
      }
      scheduleUpdate()
    }, { root, rootMargin: '220px 0px' })
    const eventObserver = observeNearby(eventScroll, nearbyEvents)
    const vodObserver = observeNearby(vodScroll, nearbyVods)
    for (const card of sources.keys()) eventObserver.observe(card)
    new Set([...sources.values()].map((source) => source.vodCard)).forEach((card) => vodObserver.observe(card))
    const resizeObserver = new ResizeObserver(scheduleUpdate)
    resizeObserver.observe(tracks)
    resizeObserver.observe(eventScroll)
    resizeObserver.observe(vodScroll)
    const allocationGrid = eventScroll.querySelector('.allocation-grid')
    if (allocationGrid) resizeObserver.observe(allocationGrid)
    eventScroll.addEventListener('scroll', scheduleUpdate, { passive: true })
    vodScroll.addEventListener('scroll', scheduleUpdate, { passive: true })
    window.addEventListener('resize', scheduleUpdate)
    scheduleUpdate()

    return () => {
      if (frame !== null) window.cancelAnimationFrame(frame)
      eventObserver.disconnect()
      vodObserver.disconnect()
      resizeObserver.disconnect()
      eventScroll.removeEventListener('scroll', scheduleUpdate)
      vodScroll.removeEventListener('scroll', scheduleUpdate)
      window.removeEventListener('resize', scheduleUpdate)
    }
  }, [tracksRef, events, vods, videoProjects, storyboardView, vodsLoading, eventsLoading, dragTarget])

  const { width, height, clipTop, clipRight, clipBottom, clipLeft, paths } = drawing
  const horizontalFadeWidth = 84
  const horizontalFadeOffset = Math.min(
    0.2,
    horizontalFadeWidth / Math.max(1, width - clipLeft - clipRight),
  )
  return (
    <svg
      className="connector-overlay"
      style={{
        clipPath: `inset(${clipTop}px ${clipRight}px ${clipBottom}px ${clipLeft}px)`,
        maskImage: `linear-gradient(to bottom, transparent ${clipTop}px, black ${clipTop + 28}px, black calc(100% - ${clipBottom + 28}px), transparent calc(100% - ${clipBottom}px))`,
      }}
      aria-hidden="true"
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
    >
      {storyboardView && (
        <defs>
          <linearGradient
            id="storyboard-connector-horizontal-fade"
            gradientUnits="userSpaceOnUse"
            x1={clipLeft}
            y1="0"
            x2={width - clipRight}
            y2="0"
          >
            <stop offset="0%" stopColor="white" stopOpacity="0" />
            <stop offset={`${horizontalFadeOffset * 100}%`} stopColor="white" stopOpacity="1" />
            <stop offset={`${(1 - horizontalFadeOffset) * 100}%`} stopColor="white" stopOpacity="1" />
            <stop offset="100%" stopColor="white" stopOpacity="0" />
          </linearGradient>
          <mask
            id="storyboard-connector-horizontal-mask"
            maskUnits="userSpaceOnUse"
            x="0"
            y="0"
            width={width}
            height={height}
          >
            <rect width={width} height={height} fill="url(#storyboard-connector-horizontal-fade)" />
          </mask>
        </defs>
      )}
      <g mask={storyboardView ? 'url(#storyboard-connector-horizontal-mask)' : undefined}>
        {paths.map(({ id, path, color }) => <path key={id} d={path} stroke={color} />)}
      </g>
    </svg>
  )
}

function App() {
  const [channels, setChannels] = useState<Channel[]>([])
  const [vods, setVods] = useState<Vod[]>([])
  const [shorts, setShorts] = useState<boolean | null>(null)
  const [events, setEvents] = useState<LoreEvent[]>([])
  const [videoProjects, setVideoProjects] = useState<VideoProject[]>([])
  const [projectDirectory, setProjectDirectory] = useState(getStoredProjectDirectory)
  const [directoryDraft, setDirectoryDraft] = useState(projectDirectory)
  const [legacyGeminiApiKey, setLegacyGeminiApiKey] = useState(getStoredGeminiApiKey)
  const [geminiApiKeyDraft, setGeminiApiKeyDraft] = useState('')
  const [geminiApiKeyConfigured, setGeminiApiKeyConfigured] = useState(false)
  const [geminiApiKeyLoading, setGeminiApiKeyLoading] = useState(Boolean(projectDirectory))
  const [geminiApiKeyNotice, setGeminiApiKeyNotice] = useState('')
  const [geminiApiKeyError, setGeminiApiKeyError] = useState('')
  const [directoryError, setDirectoryError] = useState('')
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [channelFormOpen, setChannelFormOpen] = useState(false)
  const [channelUrlDraft, setChannelUrlDraft] = useState('')
  const [channelNameDraft, setChannelNameDraft] = useState('')
  const [channelError, setChannelError] = useState('')
  const [loadedChannelsDirectory, setLoadedChannelsDirectory] = useState('')
  const [channelsLoadError, setChannelsLoadError] = useState('')
  const [channelSaving, setChannelSaving] = useState(false)
  const [fetchingChannelURL, setFetchingChannelURL] = useState<string | null>(null)
  const [vodsFetchError, setVodsFetchError] = useState('')
  const [vodsFetchNotice, setVodsFetchNotice] = useState('')
  const [loadedVodsDirectory, setLoadedVodsDirectory] = useState('')
  const [vodsLoadError, setVodsLoadError] = useState('')
  const [loadedEventsDirectory, setLoadedEventsDirectory] = useState('')
  const [eventsLoadError, setEventsLoadError] = useState('')
  const [loadedVideoProjectsDirectory, setLoadedVideoProjectsDirectory] = useState('')
  const [videoProjectsLoadError, setVideoProjectsLoadError] = useState('')
  const [videoProjectSaving, setVideoProjectSaving] = useState(false)
  const [storyboardSaving, setStoryboardSaving] = useState(false)
  const [storyboardError, setStoryboardError] = useState('')
  const [storyboardView, setStoryboardView] = useState(false)
  const [videoProjectFormOpen, setVideoProjectFormOpen] = useState(false)
  const [videoProjectNameDraft, setVideoProjectNameDraft] = useState('')
  const [editingVideoProjectID, setEditingVideoProjectID] = useState<string | null>(null)
  const [videoProjectTitleDraft, setVideoProjectTitleDraft] = useState('')
  const [videoProjectTypeDraft, setVideoProjectTypeDraft] = useState<VideoProject['projectType']>('Storyline')
  const [storyboardDrag, setStoryboardDrag] = useState<{ eventID: string; sourceProjectID: string | null } | null>(null)
  const [extractionStatus, setExtractionStatus] = useState('')
  const [extractingVideoID, setExtractingVideoID] = useState<string | null>(null)
  const [eventExtractionError, setEventExtractionError] = useState('')
  const [eventExtractionNotice, setEventExtractionNotice] = useState('')
  const [eventSaving, setEventSaving] = useState(false)
  const [eventSaveError, setEventSaveError] = useState('')
  const [downloadedClipEventIDs, setDownloadedClipEventIDs] = useState<Set<string>>(() => new Set())
  const [downloadingClipEventIDs, setDownloadingClipEventIDs] = useState<Set<string>>(() => new Set())
  const [clipDownloadError, setClipDownloadError] = useState<{ eventID: string; message: string } | null>(null)
  const [clipDownloadStatusError, setClipDownloadStatusError] = useState('')
  const [filepathDraft, setFilepathDraft] = useState('')
  const [newEventSourceType, setNewEventSourceType] = useState<EventSourceType>('manual')
  const [newEventVodID, setNewEventVodID] = useState('')
  const [newEventStarttime, setNewEventStarttime] = useState('')
  const [newEventEndtime, setNewEventEndtime] = useState('')
  const [eventDialog, setEventDialog] = useState<
    | { mode: 'add'; datetime: string }
    | { mode: 'edit' | 'delete'; eventID: string }
    | { mode: 'delete-vod-events'; videoID: string }
    | null
  >(null)
  const eventDialogRef = useRef<HTMLDialogElement>(null)
  const descriptionInputRef = useRef<HTMLTextAreaElement>(null)
  const [descriptionDraft, setDescriptionDraft] = useState('')
  const [datetimeDraft, setDatetimeDraft] = useState<string | null>(null)
  const resizeStartX = useRef<number | null>(null)
  const allocationGridRef = useRef<HTMLDivElement>(null)
  const tracksRef = useRef<HTMLDivElement>(null)
  const eventRowRefs = useRef(new Map<string, HTMLDivElement>())
  const eventsRef = useRef(events)
  const [dragState, setDragState] = useState<{ eventID: string; originalIndex: number; targetIndex: number } | null>(null)
  const dragStateRef = useRef<{ eventID: string; originalIndex: number; targetIndex: number } | null>(null)
  const dragCleanupRef = useRef<(() => void) | null>(null)
  const channelsLoading = Boolean(projectDirectory) && loadedChannelsDirectory !== projectDirectory && !channelsLoadError
  const vodsLoading = Boolean(projectDirectory) && loadedVodsDirectory !== projectDirectory && !vodsLoadError
  const eventsLoading = Boolean(projectDirectory) && loadedEventsDirectory !== projectDirectory && !eventsLoadError
  const videoProjectsLoading = Boolean(projectDirectory) &&
    loadedVideoProjectsDirectory !== projectDirectory && !videoProjectsLoadError
  const eventWriteInProgress = eventSaving || Boolean(extractingVideoID) || storyboardSaving ||
    videoProjectSaving || downloadingClipEventIDs.size > 0
  const eventWritesDisabled = eventWriteInProgress || storyboardSaving || videoProjectSaving ||
    eventsLoading || Boolean(eventsLoadError) || videoProjectsLoading || Boolean(videoProjectsLoadError) || !projectDirectory
  const storyboardWritesDisabled = eventWritesDisabled || videoProjectsLoading ||
    Boolean(videoProjectsLoadError) || !projectDirectory
  const vodsById = useMemo(() => new Map(vods.map((vod) => [vod.videoID, vod])), [vods])
  const eventsById = useMemo(() => new Map(events.map((event) => [event.eventID, event])), [events])
  const vodIdsWithEvents = useMemo(() => new Set(
    events.flatMap((event) => event.sourceType === 'VOD' && event.vodId ? [event.vodId] : []),
  ), [events])

  useEffect(() => {
    eventsRef.current = events
  }, [events])

  useEffect(() => () => {
    dragCleanupRef.current?.()
  }, [])

  useEffect(() => {
    if (!projectDirectory) return

    let isCurrent = true
    loadChannels(projectDirectory)
      .then((storedChannels) => {
        if (isCurrent) {
          setChannels(storedChannels)
          setLoadedChannelsDirectory(projectDirectory)
        }
      })
      .catch((error: unknown) => {
        if (isCurrent) setChannelsLoadError(error instanceof Error ? error.message : 'Unable to load channels.')
      })

    return () => {
      isCurrent = false
    }
  }, [projectDirectory])

  useEffect(() => {
    if (!projectDirectory) return

    let isCurrent = true
    loadProjects(projectDirectory)
      .then((storedProjects) => {
        if (isCurrent) {
          setVideoProjects(storedProjects)
          setLoadedVideoProjectsDirectory(projectDirectory)
        }
      })
      .catch((error: unknown) => {
        if (isCurrent) {
          setVideoProjectsLoadError(error instanceof Error ? error.message : 'Unable to load video projects.')
        }
      })

    return () => {
      isCurrent = false
    }
  }, [projectDirectory])

  useEffect(() => {
    if (!projectDirectory) return

    let isCurrent = true
    getGeminiApiKeyStatus(projectDirectory)
      .then(async (configured) => {
        if (legacyGeminiApiKey) {
          if (!configured) {
            await persistGeminiApiKey(projectDirectory, legacyGeminiApiKey)
            if (isCurrent) setGeminiApiKeyNotice('Moved the saved key from this browser into the project folder.')
          }
          localStorage.removeItem(GEMINI_API_KEY_STORAGE_KEY)
          setLegacyGeminiApiKey('')
          configured = true
        }
        if (isCurrent) setGeminiApiKeyConfigured(configured)
      })
      .catch((error: unknown) => {
        if (isCurrent) {
          setGeminiApiKeyConfigured(false)
          setGeminiApiKeyError(error instanceof Error ? error.message : 'Unable to load the Gemini API key.')
        }
      })
      .finally(() => {
        if (isCurrent) setGeminiApiKeyLoading(false)
      })

    return () => {
      isCurrent = false
    }
  }, [projectDirectory, legacyGeminiApiKey])

  useEffect(() => {
    if (!projectDirectory) return

    let isCurrent = true
    loadVods(projectDirectory)
      .then((storedVods) => {
        if (isCurrent) {
          setVods(storedVods)
          setLoadedVodsDirectory(projectDirectory)
        }
      })
      .catch((error: unknown) => {
        if (isCurrent) setVodsLoadError(error instanceof Error ? error.message : 'Unable to load VODs.')
      })

    return () => {
      isCurrent = false
    }
  }, [projectDirectory])

  useEffect(() => {
    if (!projectDirectory) return

    let isCurrent = true
    loadEvents(projectDirectory)
      .then(async (storedEvents) => {
        if (isCurrent) {
          const normalizedEvents = sortEventsNewestFirst(normalizeEventAllocations(storedEvents))
          if (normalizedEvents.some((item, index) => item !== storedEvents[index])) {
            await saveEvents(projectDirectory, normalizedEvents)
          }
          if (isCurrent) {
            setEvents(normalizedEvents)
            setLoadedEventsDirectory(projectDirectory)
          }
        }
      })
      .catch((error: unknown) => {
        if (isCurrent) setEventsLoadError(error instanceof Error ? error.message : 'Unable to load events.')
      })

    return () => {
      isCurrent = false
    }
  }, [projectDirectory])

  useEffect(() => {
    if (!projectDirectory) return

    let isCurrent = true
    void pendingJobs(projectDirectory).then(jobs => {
      if (!isCurrent) return
      for (const job of jobs) {
        const id = job.eventID
        if (job.action === 'clip' && id) {
          setDownloadingClipEventIDs(current => new Set(current).add(id))
          void reconnect(job).then(async response => {
            if (!response.ok) throw new Error((await response.json()).error)
            if (isCurrent) setDownloadedClipEventIDs(current => new Set(current).add(id))
          }).catch(error => {
            if (isCurrent) setClipDownloadError({ eventID: id, message: String(error) })
          }).finally(() => {
            if (isCurrent) setDownloadingClipEventIDs(current => {
              const next = new Set(current)
              next.delete(id)
              return next
            })
          })
        } else if (job.action === 'extract' && job.videoID) {
          setExtractingVideoID(job.videoID)
          void reconnect(job, setExtractionStatus).then(async response => {
            if (!response.ok) throw new Error((await response.json()).error)
            const [saved, sources] = await Promise.all([loadEvents(projectDirectory), loadVods(projectDirectory)])
            if (isCurrent) {
              setEvents(sortEventsNewestFirst(normalizeEventAllocations(saved)))
              setVods(sources)
            }
          }).catch(error => {
            if (isCurrent) setEventExtractionError(String(error))
          }).finally(() => {
            if (isCurrent) {
              setExtractingVideoID(null)
              setExtractionStatus('')
            }
          })
        }
      }
    }).catch(error => { if (isCurrent) setClipDownloadStatusError(String(error)) })
    loadDownloadedClipEventIDs(projectDirectory)
      .then((eventIDs) => {
        if (isCurrent) {
          setDownloadedClipEventIDs((current) => new Set([...current, ...eventIDs]))
          setClipDownloadStatusError('')
        }
      })
      .catch((error: unknown) => {
        if (isCurrent) {
          setClipDownloadStatusError(error instanceof Error ? error.message : 'Unable to load downloaded clips.')
        }
      })

    return () => {
      isCurrent = false
    }
  }, [projectDirectory])

  const openSettings = () => {
    setDirectoryDraft(projectDirectory)
    setGeminiApiKeyDraft('')
    setDirectoryError('')
    setGeminiApiKeyNotice('')
    setGeminiApiKeyError('')
    setSettingsOpen(true)
  }

  const saveProjectDirectory = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (eventWriteInProgress) return
    const directory = directoryDraft.trim()

    if (!isWindowsDirectory(directory)) {
      setDirectoryError('Enter a OneDrive path or an absolute Windows path.')
      return
    }
    if (directory === projectDirectory) {
      setSettingsOpen(false)
      return
    }

    localStorage.setItem(PROJECT_DIRECTORY_STORAGE_KEY, directory)
    setChannels([])
    setVods([])
    setEvents([])
    setVideoProjects([])
    setLoadedChannelsDirectory('')
    setLoadedVodsDirectory('')
    setLoadedEventsDirectory('')
    setLoadedVideoProjectsDirectory('')
    setChannelsLoadError('')
    setVodsLoadError('')
    setEventsLoadError('')
    setVideoProjectsLoadError('')
    setVodsFetchError('')
    setVodsFetchNotice('')
    setEventExtractionError('')
    setEventExtractionNotice('')
    setEventSaveError('')
    setDownloadedClipEventIDs(new Set())
    setClipDownloadError(null)
    setClipDownloadStatusError('')
    setGeminiApiKeyError('')
    setGeminiApiKeyConfigured(false)
    setGeminiApiKeyLoading(true)
    setGeminiApiKeyDraft('')
    setProjectDirectory(directory)
    setSettingsOpen(false)
  }

  const clearProjectDirectory = () => {
    if (eventWriteInProgress) return
    localStorage.setItem(PROJECT_DIRECTORY_STORAGE_KEY, '')
    setProjectDirectory('')
    setChannels([])
    setVods([])
    setEvents([])
    setVideoProjects([])
    setLoadedChannelsDirectory('')
    setLoadedVodsDirectory('')
    setLoadedEventsDirectory('')
    setLoadedVideoProjectsDirectory('')
    setChannelsLoadError('')
    setVodsLoadError('')
    setEventsLoadError('')
    setVideoProjectsLoadError('')
    setVodsFetchError('')
    setVodsFetchNotice('')
    setEventExtractionError('')
    setEventExtractionNotice('')
    setEventSaveError('')
    setDownloadedClipEventIDs(new Set())
    setClipDownloadError(null)
    setClipDownloadStatusError('')
    setGeminiApiKeyConfigured(false)
    setGeminiApiKeyLoading(false)
    setGeminiApiKeyDraft('')
    setDirectoryDraft('')
    setDirectoryError('')
  }

  const saveGeminiApiKey = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const apiKey = geminiApiKeyDraft.trim()
    if (!projectDirectory) {
      setGeminiApiKeyError('Set the project directory before saving a Gemini API key.')
      return
    }
    if (!apiKey) {
      setGeminiApiKeyError('Enter a Gemini API key.')
      return
    }

    setGeminiApiKeyLoading(true)
    setGeminiApiKeyError('')
    setGeminiApiKeyNotice('')
    try {
      await persistGeminiApiKey(projectDirectory, apiKey)
      localStorage.removeItem(GEMINI_API_KEY_STORAGE_KEY)
      setLegacyGeminiApiKey('')
      setGeminiApiKeyConfigured(true)
      setGeminiApiKeyDraft('')
      setGeminiApiKeyNotice('Gemini API key saved in this project folder.')
    } catch (error) {
      setGeminiApiKeyError(error instanceof Error ? error.message : 'Unable to save the Gemini API key.')
    } finally {
      setGeminiApiKeyLoading(false)
    }
  }

  const clearGeminiApiKey = async () => {
    if (!projectDirectory) {
      localStorage.removeItem(GEMINI_API_KEY_STORAGE_KEY)
      setLegacyGeminiApiKey('')
      return
    }

    setGeminiApiKeyLoading(true)
    setGeminiApiKeyError('')
    setGeminiApiKeyNotice('')
    try {
      await removeGeminiApiKey(projectDirectory)
      localStorage.removeItem(GEMINI_API_KEY_STORAGE_KEY)
      setLegacyGeminiApiKey('')
      setGeminiApiKeyConfigured(false)
      setGeminiApiKeyDraft('')
      setGeminiApiKeyNotice('Gemini API key removed from this project folder.')
    } catch (error) {
      setGeminiApiKeyError(error instanceof Error ? error.message : 'Unable to remove the Gemini API key.')
    } finally {
      setGeminiApiKeyLoading(false)
    }
  }

  const addChannel = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setChannelError('')

    if (!projectDirectory) {
      setChannelError('Set the project directory in Settings before adding a channel.')
      return
    }

    let normalizedUrl: URL
    try {
      normalizedUrl = new URL(channelUrlDraft.trim())
    } catch {
      setChannelError('Enter a valid channel URL.')
      return
    }
    if (normalizedUrl.protocol !== 'https:' && normalizedUrl.protocol !== 'http:') {
      setChannelError('Channel URLs must use HTTP or HTTPS.')
      return
    }

    const channelURL = channelUrlDraft.trim()
    if (channels.some((channel) => channel.channelURL === channelURL)) {
      setChannelError('That channel URL has already been added.')
      return
    }

    const channelName = channelNameDraft.trim() || getChannelNameFromUrl(channelURL)
    if (!channelName) {
      setChannelError('Enter a channel name, or use a URL with a recognizable name.')
      return
    }

    const updatedChannels: Channel[] = [...channels, { channelURL, channelName }]
    setChannelSaving(true)
    try {
      await saveChannels(projectDirectory, updatedChannels)
      setChannels(updatedChannels)
      setChannelUrlDraft('')
      setChannelNameDraft('')
      setChannelFormOpen(false)
    } catch (error) {
      setChannelError(error instanceof Error ? error.message : 'Unable to save the channel.')
    } finally {
      setChannelSaving(false)
    }
  }

  const fetchVodsForChannel = async (channel: Channel) => {
    if (!projectDirectory || fetchingChannelURL) return
    setFetchingChannelURL(channel.channelURL)
    setVodsFetchError('')
    setVodsFetchNotice('')

    try {
      const result = await fetchChannelVods(projectDirectory, channel.channelURL)
      setVods(result.vods)
      setVodsFetchNotice(
        result.addedCount === 0
          ? `No new VODs found for ${channel.channelName}.`
          : `Added ${result.addedCount} VOD${result.addedCount === 1 ? '' : 's'} from ${channel.channelName}.`,
      )
    } catch (error) {
      setVodsFetchError(error instanceof Error ? error.message : `Unable to fetch VODs from ${channel.channelName}.`)
    } finally {
      setFetchingChannelURL(null)
    }
  }

  const extractEventsForVod = async (vod: Vod) => {
    if (eventWritesDisabled) return
    if (!geminiApiKeyConfigured) {
      setEventExtractionError('Add a Gemini API key in Settings before extracting events.')
      openSettings()
      return
    }

    setExtractingVideoID(vod.videoID)
    setEventExtractionError('')
    setEventExtractionNotice('')

    try {
      const result = await fetchVodEvents(projectDirectory, vod, setExtractionStatus)
      const updatedEvents = sortEventsNewestFirst(normalizeEventAllocations([
        ...events.filter((event) => !(event.sourceType === 'VOD' && event.vodId === vod.videoID)),
        ...result.events,
      ]))
      const eventIDs = new Set(updatedEvents.map((event) => event.eventID))
      const updatedProjects = videoProjects.map((project) => ({
        ...project,
        eventIDs: project.eventIDs.filter((eventID) => eventIDs.has(eventID)),
      }))
      const synchronizedEvents = syncEventProjectAllocations(updatedEvents, updatedProjects)
      const updatedVods = vods.map((item) =>
        item.videoID === vod.videoID ? { ...item, extractedEvents: true } : item,
      )
      if (!await saveStoryboardChanges(updatedProjects, synchronizedEvents)) return
      await saveVods(projectDirectory, updatedVods)
      setVods(updatedVods)
      setEventExtractionNotice(
        result.transcriptReused
          ? `Extracted ${result.events.length} event${result.events.length === 1 ? '' : 's'} from the cached transcript.`
          : `Extracted ${result.events.length} event${result.events.length === 1 ? '' : 's'} and saved the transcript.`,
      )
    } catch (error) {
      setEventExtractionError(error instanceof Error ? error.message : `Unable to extract events from ${vod.vodTitle}.`)
    } finally {
      setExtractionStatus('')
      setExtractingVideoID(null)
    }
  }

  const saveEventChanges = async (updatedEvents: LoreEvent[]) => {
    if (eventWritesDisabled) return false
    const eventIDs = new Set(updatedEvents.map((event) => event.eventID))
    const updatedProjects = videoProjects.map((project) => {
      const eventIDsInProject = project.eventIDs.filter((eventID) => eventIDs.has(eventID))
      return eventIDsInProject.length === project.eventIDs.length ? project : { ...project, eventIDs: eventIDsInProject }
    })
    const synchronizedEvents = syncEventProjectAllocations(updatedEvents, updatedProjects)
    if (updatedProjects.some((project, index) => project !== videoProjects[index]) ||
      synchronizedEvents.some((item, index) => item !== updatedEvents[index])) {
      return saveStoryboardChanges(updatedProjects, synchronizedEvents)
    }

    setEventSaving(true)
    setEventSaveError('')
    try {
      await saveEvents(projectDirectory, updatedEvents)
      setEvents(updatedEvents)
      eventsRef.current = updatedEvents
      return true
    } catch (error) {
      setEventSaveError(error instanceof Error ? error.message : 'Unable to save event changes.')
      return false
    } finally {
      setEventSaving(false)
    }
  }

  const saveStoryboardChanges = async (updatedProjects: VideoProject[], updatedEvents: LoreEvent[]) => {
    setStoryboardSaving(true)
    setStoryboardError('')
    let eventsSaved = false
    try {
      await saveEvents(projectDirectory, updatedEvents)
      eventsSaved = true
      await saveProjects(projectDirectory, updatedProjects)
      setEvents(updatedEvents)
      eventsRef.current = updatedEvents
      setVideoProjects(updatedProjects)
      return true
    } catch (error) {
      let message = error instanceof Error ? error.message : 'Unable to save storyboard changes.'
      if (eventsSaved) {
        try {
          await saveEvents(projectDirectory, events)
        } catch (rollbackError) {
          const rollbackMessage = rollbackError instanceof Error ? rollbackError.message : 'Unable to restore the previous events.'
          message = `${message} The previous event data could not be restored: ${rollbackMessage}`
        }
      }
      setStoryboardError(message)
      setEventSaveError(message)
      return false
    } finally {
      setStoryboardSaving(false)
    }
  }

  const createVideoProject = async (submitEvent: FormEvent<HTMLFormElement>) => {
    submitEvent.preventDefault()
    const projectName = videoProjectNameDraft.trim()
    if (!projectName) {
      setStoryboardError('Enter a name for the video project.')
      return
    }
    if (videoProjects.some((project) => project.projectName.toLocaleLowerCase() === projectName.toLocaleLowerCase())) {
      setStoryboardError('A video project with that name already exists.')
      return
    }
    const project: VideoProject = {
      projectID: `video-${crypto.randomUUID()}`,
      projectName,
      projectType: videoProjectTypeDraft,
      eventIDs: [],
    }
    const updatedProjects = [...videoProjects, project]
    setVideoProjectSaving(true)
    setStoryboardError('')
    try {
      await saveProjects(projectDirectory, updatedProjects)
      setVideoProjects(updatedProjects)
      setVideoProjectNameDraft('')
      setVideoProjectFormOpen(false)
    } catch (error) {
      setStoryboardError(error instanceof Error ? error.message : 'Unable to create the video project.')
    } finally {
      setVideoProjectSaving(false)
    }
  }

  const saveVideoProjectTitle = async (
    submitEvent: FormEvent<HTMLFormElement>,
    videoProject: VideoProject,
  ) => {
    submitEvent.preventDefault()
    const projectName = videoProjectTitleDraft.trim()
    if (!projectName) {
      setStoryboardError('Enter a name for the video project.')
      return
    }
    if (videoProjects.some((project) =>
      project.projectID !== videoProject.projectID &&
      project.projectName.toLocaleLowerCase() === projectName.toLocaleLowerCase()
    )) {
      setStoryboardError('A video project with that name already exists.')
      return
    }
    if (projectName === videoProject.projectName) {
      setEditingVideoProjectID(null)
      setVideoProjectTitleDraft('')
      return
    }

    const updatedProjects = videoProjects.map((project) =>
      project.projectID === videoProject.projectID ? { ...project, projectName } : project
    )
    setVideoProjectSaving(true)
    setStoryboardError('')
    try {
      await saveProjects(projectDirectory, updatedProjects)
      setVideoProjects(updatedProjects)
      setEditingVideoProjectID(null)
      setVideoProjectTitleDraft('')
    } catch (error) {
      setStoryboardError(error instanceof Error ? error.message : 'Unable to rename the video project.')
    } finally {
      setVideoProjectSaving(false)
    }
  }

  const dropStoryboardEvent = async (
    dropEvent: ReactDragEvent<HTMLElement>,
    destinationProjectID: string | null,
    destinationIndex?: number,
  ) => {
    dropEvent.preventDefault()
    dropEvent.stopPropagation()
    const transferEventID = dropEvent.dataTransfer.getData('text/plain')
    const transferProjectID = dropEvent.dataTransfer.getData('application/x-loremanor-source-project')
    const draggedEventID = storyboardDrag?.eventID ?? transferEventID
    const sourceProjectID = storyboardDrag ? storyboardDrag.sourceProjectID : transferProjectID || null
    setStoryboardDrag(null)
    if (!draggedEventID || storyboardWritesDisabled) return

    const updatedProjects = videoProjects.map((project) => {
      const originalIndex = project.eventIDs.indexOf(draggedEventID)
      const insertionIndex = destinationIndex !== undefined &&
        sourceProjectID === destinationProjectID &&
        originalIndex >= 0 &&
        originalIndex < destinationIndex
        ? destinationIndex - 1
        : destinationIndex
      let eventIDs = project.eventIDs.filter((eventID) =>
        !(project.projectID === sourceProjectID && eventID === draggedEventID),
      )
      if (project.projectID === destinationProjectID && !eventIDs.includes(draggedEventID)) {
        const index = insertionIndex === undefined ? eventIDs.length : Math.max(0, Math.min(insertionIndex, eventIDs.length))
        eventIDs = [...eventIDs.slice(0, index), draggedEventID, ...eventIDs.slice(index)]
      } else if (project.projectID === destinationProjectID && insertionIndex !== undefined) {
        const currentIndex = eventIDs.indexOf(draggedEventID)
        if (currentIndex >= 0) {
          eventIDs = eventIDs.filter((eventID) => eventID !== draggedEventID)
          const index = Math.max(0, Math.min(insertionIndex, eventIDs.length))
          eventIDs = [...eventIDs.slice(0, index), draggedEventID, ...eventIDs.slice(index)]
        }
      }
      const unchanged = eventIDs.length === project.eventIDs.length &&
        eventIDs.every((eventID, index) => eventID === project.eventIDs[index])
      return unchanged ? project : { ...project, eventIDs }
    })
    if (updatedProjects.every((project, index) => project === videoProjects[index])) return
    const updatedEvents = syncEventProjectAllocations(events, updatedProjects)
    await saveStoryboardChanges(updatedProjects, updatedEvents)
  }

  const openAddEventDialog = (above?: LoreEvent, below?: LoreEvent) => {
    if (eventWritesDisabled) return
    setEventSaveError('')
    setDescriptionDraft('')
    setFilepathDraft('')
    setNewEventSourceType('manual')
    setNewEventVodID('')
    setNewEventStarttime('')
    setNewEventEndtime('')
    const datetime = computeInsertionDatetime(above, below)
    setDatetimeDraft(getLocalDatetimeInputValue(datetime))
    setEventDialog({ mode: 'add', datetime })
  }

  const openEventDialog = (mode: 'edit' | 'delete', event: LoreEvent) => {
    setEventSaveError('')
    setDescriptionDraft(event.description)
    setFilepathDraft(event.filepath ?? '')
    setDatetimeDraft(null)
    setEventDialog({ mode, eventID: event.eventID })
  }

  const openRemoveVodEventsDialog = (vod: Vod) => {
    setEventSaveError('')
    setEventDialog({ mode: 'delete-vod-events', videoID: vod.videoID })
  }

  const editedEvent = eventDialog?.mode === 'edit'
    ? events.find((event) => event.eventID === eventDialog.eventID)
    : undefined
  const vodForEventDialog = eventDialog?.mode === 'delete-vod-events'
    ? vods.find((vod) => vod.videoID === eventDialog.videoID)
    : undefined

  useLayoutEffect(() => {
    if (!eventDialog) return
    eventDialogRef.current?.showModal()
    if (eventDialog.mode === 'add') descriptionInputRef.current?.focus()
  }, [eventDialog])

  const submitEventDialog = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!eventDialog) return
    const description = descriptionInputRef.current?.value.trim() ?? ''
    if ((eventDialog.mode === 'add' || eventDialog.mode === 'edit') && !description) {
      setEventSaveError('Enter an event description.')
      return
    }
    const savesManualEvent = eventDialog.mode === 'add'
      ? newEventSourceType === 'manual'
      : editedEvent?.sourceType === 'manual'
    const filepath = filepathDraft.trim()
    if (savesManualEvent && filepath && !isWindowsMediaPath(filepath)) {
      setEventSaveError('Enter a OneDrive path or absolute Windows filepath for the media attachment.')
      return
    }
    if (savesManualEvent && filepath && !getMediaKind(filepath)) {
      setEventSaveError('Choose an image or video file.')
      return
    }
    let updatedDatetime: string | undefined
    let addedDatetime: string | null = null
    let addedVod: Vod | undefined
    let addedStarttime = ''
    let addedEndtime = ''
    if (eventDialog.mode === 'add') {
      if (newEventSourceType === 'VOD') {
        addedVod = vods.find((vod) => vod.videoID === newEventVodID)
        if (!addedVod) {
          setEventSaveError('Choose a VOD for this event.')
          return
        }
        addedStarttime = newEventStarttime.trim()
        addedEndtime = newEventEndtime.trim()
        const startSeconds = parseTimestampSeconds(addedStarttime)
        const endSeconds = parseTimestampSeconds(addedEndtime)
        if (startSeconds === null || endSeconds === null ||
          !Number.isFinite(new Date(startSeconds * 1000).getTime()) ||
          !Number.isFinite(new Date(endSeconds * 1000).getTime()) ||
          endSeconds <= startSeconds) {
          setEventSaveError('Enter valid start and end times, with the end after the start.')
          return
        }
        addedDatetime = getVodEventDatetime(addedVod, addedStarttime)
        if (Number.isFinite(Date.parse(addedVod.datetime)) && addedDatetime === null) {
          setEventSaveError('The VOD start time and event offset produce an invalid date.')
          return
        }
      } else {
        const timestamp = Date.parse(datetimeDraft ?? getLocalDatetimeInputValue(eventDialog.datetime))
        if (!Number.isFinite(timestamp)) {
          setEventSaveError('Enter a valid date and time.')
          return
        }
        addedDatetime = new Date(timestamp).toISOString()
      }
    } else if (editedEvent?.sourceType === 'manual' && datetimeDraft !== null &&
      datetimeDraft !== getLocalDatetimeInputValue(editedEvent.datetime)) {
      const timestamp = Date.parse(datetimeDraft)
      if (!Number.isFinite(timestamp)) {
        setEventSaveError('Enter a valid date and time.')
        return
      }
      updatedDatetime = new Date(timestamp).toISOString()
    }
    if (eventDialog.mode === 'delete-vod-events') {
      const updatedEvents = events.filter(
        (item) => !(item.sourceType === 'VOD' && item.vodId === eventDialog.videoID),
      )
      const eventIDs = new Set(updatedEvents.map((item) => item.eventID))
      const updatedProjects = videoProjects.map((project) => ({
        ...project,
        eventIDs: project.eventIDs.filter((eventID) => eventIDs.has(eventID)),
      }))
      const synchronizedEvents = syncEventProjectAllocations(updatedEvents, updatedProjects)
      const updatedVods = vods.map((vod) =>
        vod.videoID === eventDialog.videoID ? { ...vod, extractedEvents: false } : vod,
      )
      setEventSaving(true)
      setEventSaveError('')
      try {
        if (!await saveStoryboardChanges(updatedProjects, synchronizedEvents)) return
        await saveVods(projectDirectory, updatedVods)
        setVods(updatedVods)
        eventDialogRef.current?.close()
      } catch (error) {
        setEventSaveError(error instanceof Error ? error.message : 'Unable to remove VOD events.')
      } finally {
        setEventSaving(false)
      }
      return
    }
    const updatedEvents = eventDialog.mode === 'add'
      ? sortEventsNewestFirst([
        ...events,
        {
          eventID: `event-${crypto.randomUUID()}`,
          sourceType: newEventSourceType,
          vodId: addedVod?.videoID ?? null,
          datetime: addedDatetime,
          starttime: addedStarttime,
          endtime: addedEndtime,
          description,
          ...(newEventSourceType === 'manual' && filepath ? { filepath } : {}),
          shortsViable: null,
          allocatedTracks: ['Devlog'],
          projectAllocations: [],
        },
      ])
      : eventDialog.mode === 'delete'
        ? events.filter(({ eventID }) => eventID !== eventDialog.eventID)
        : events.map((item) => item.eventID === eventDialog.eventID
          ? {
            ...item,
            description,
            datetime: updatedDatetime ?? item.datetime,
            ...(item.sourceType === 'manual' ? { filepath: filepath || undefined } : {}),
          }
          : item)
    if (await saveEventChanges(
      eventDialog.mode === 'add' || updatedDatetime ? sortEventsNewestFirst(updatedEvents) : updatedEvents,
    )) {
      eventDialogRef.current?.close()
    }
  }

  const startEventDrag = (pointer: PointerEvent<HTMLElement>, event: LoreEvent) => {
    if (eventWritesDisabled || !pointer.isPrimary || pointer.button !== 0 || event.sourceType !== 'manual') return
    if ((pointer.target as HTMLElement).closest('button, a, input, textarea, select, .event-resize-handle')) return

    const originalIndex = eventsRef.current.findIndex((item) => item.eventID === event.eventID)
    if (originalIndex < 0) return

    dragCleanupRef.current?.()
    const pointerId = pointer.pointerId
    const startY = pointer.clientY
    const eventID = event.eventID

    const cleanup = () => {
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onCancel)
      window.removeEventListener('keydown', onKeyDown)
      dragCleanupRef.current = null
    }

    const onCancel = () => {
      cleanup()
      dragStateRef.current = null
      setDragState(null)
    }

    const onKeyDown = (keyEvent: KeyboardEvent) => {
      if (keyEvent.key === 'Escape') onCancel()
    }

    const onPointerMove = (moveEvent: globalThis.PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return
      if (!dragStateRef.current) {
        if (Math.abs(moveEvent.clientY - startY) < 4) return
        const initial = { eventID, originalIndex, targetIndex: originalIndex }
        dragStateRef.current = initial
        setDragState(initial)
      }

      const otherEvents = eventsRef.current.filter((item) => item.eventID !== eventID)
      let nextTargetIndex = 0
      for (const other of otherEvents) {
        const row = eventRowRefs.current.get(other.eventID)
        if (!row) continue
        const rect = row.getBoundingClientRect()
        if (moveEvent.clientY > rect.top + rect.height / 2) nextTargetIndex += 1
      }

      if (dragStateRef.current.targetIndex !== nextTargetIndex) {
        const updated = { ...dragStateRef.current, targetIndex: nextTargetIndex }
        dragStateRef.current = updated
        setDragState(updated)
      }
    }

    const onPointerUp = (upEvent: globalThis.PointerEvent) => {
      if (upEvent.pointerId !== pointerId) return
      const finalDrag = dragStateRef.current
      cleanup()
      dragStateRef.current = null
      setDragState(null)

      if (!finalDrag || finalDrag.targetIndex === finalDrag.originalIndex) return
      const currentEvents = eventsRef.current
      const draggedEvent = currentEvents.find((item) => item.eventID === finalDrag.eventID)
      if (!draggedEvent) return

      const otherEvents = currentEvents.filter((item) => item.eventID !== finalDrag.eventID)
      const newDatetime = computeInsertionDatetime(
        otherEvents[finalDrag.targetIndex - 1],
        otherEvents[finalDrag.targetIndex],
      )
      const updatedEvent: LoreEvent = { ...draggedEvent, datetime: newDatetime }
      const reordered = [...otherEvents]
      reordered.splice(finalDrag.targetIndex, 0, updatedEvent)
      void saveEventChanges(sortEventsNewestFirst(reordered))
    }

    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onCancel)
    window.addEventListener('keydown', onKeyDown)
    dragCleanupRef.current = cleanup
  }

  const saveEventSpan = (event: LoreEvent, span: EventSpan) => {
    if (span === getEventSpan(event)) return
    void saveEventChanges(events.map((item) => item.eventID === event.eventID ? {
      ...ensureEventAllocation(item),
      allocatedTracks: [
        ...ensureEventAllocation(item).allocatedTracks.filter((track) => track !== 'Story' && track !== 'Devlog'),
        ...EVENT_SPANS[span],
      ],
    } : item))
  }

  const cancelResize = () => {
    resizeStartX.current = null
  }

  const renderResizeHandle = (event: LoreEvent, edge: ResizeEdge) => {
    const getSpanAtPointer = (pointer: PointerEvent<HTMLElement>): EventSpan => {
      const grid = allocationGridRef.current?.getBoundingClientRect()
      if (!grid || resizeStartX.current === null || Math.abs(pointer.clientX - resizeStartX.current) < 4) {
        return getEventSpan(event)
      }
      const overDevlog = pointer.clientX < grid.left + grid.width / 2
      return edge === 'left' ? (overDevlog ? 'both' : 'story') : (overDevlog ? 'devlog' : 'both')
    }

    return (
      <span
        aria-hidden="true"
        className={`event-resize-handle ${edge}`}
        title={`Drag to resize the ${edge} edge`}
        onPointerDown={(pointer) => {
          if (eventWritesDisabled || !pointer.isPrimary || pointer.button !== 0) return
          pointer.preventDefault()
          pointer.currentTarget.setPointerCapture(pointer.pointerId)
          resizeStartX.current = pointer.clientX
        }}
        onPointerUp={(pointer) => {
          if (!pointer.currentTarget.hasPointerCapture(pointer.pointerId)) return
          const span = getSpanAtPointer(pointer)
          cancelResize()
          saveEventSpan(event, span)
        }}
        onLostPointerCapture={cancelResize}
      />
    )
  }

  const pasteImageToEvent = async (
    pasteEvent: ReactClipboardEvent<HTMLElement>,
    event?: LoreEvent,
  ) => {
    const clipboardItems = Array.from(pasteEvent.clipboardData.items)
    const imageFile = clipboardItems.find((item) => item.type.startsWith('image/'))?.getAsFile() ??
      Array.from(pasteEvent.clipboardData.files).find((file) => file.type.startsWith('image/'))
    if (!imageFile) return

    pasteEvent.preventDefault()
    if (eventWritesDisabled) {
      setEventSaveError('Wait for event changes to finish saving before pasting an image.')
      return
    }

    setEventSaving(true)
    setEventSaveError('')
    try {
      if (event) {
        const result = await attachManualEventImage(projectDirectory, event.eventID, imageFile)
        eventsRef.current = result.events
        setEvents(result.events)
      } else {
        const result = await uploadManualEventImage(projectDirectory, imageFile)
        setFilepathDraft(result.filepath)
      }
    } catch (error) {
      setEventSaveError(error instanceof Error ? error.message : 'Unable to save the pasted image.')
    } finally {
      setEventSaving(false)
    }
  }

  const downloadClipForEvent = async (event: LoreEvent) => {
    if (!projectDirectory || downloadingClipEventIDs.has(event.eventID)) return

    setDownloadingClipEventIDs((current) => new Set(current).add(event.eventID))
    setClipDownloadError(null)
    try {
      await downloadVodEventClip(projectDirectory, event.eventID)
      setDownloadedClipEventIDs((current) => new Set(current).add(event.eventID))
    } catch (error) {
      setClipDownloadError({
        eventID: event.eventID,
        message: error instanceof Error ? error.message : 'Unable to download the VOD clip.',
      })
    } finally {
      setDownloadingClipEventIDs((current) => {
        const updated = new Set(current)
        updated.delete(event.eventID)
        return updated
      })
    }
  }

  const renderEventCard = (
    event: LoreEvent,
    placeholder = false,
    compact = false,
    sourceProjectID: string | null = null,
  ) => {
    const vod = event.vodId ? vodsById.get(event.vodId) : undefined
    const span = getEventSpan(event)
    const displayedSpan = span
    const durationLabel = getEventDurationLabel(event)
    const isShortsViable = event.shortsViable === true
    const isManual = event.sourceType === 'manual'
    const isDragging = !placeholder && dragState?.eventID === event.eventID
    return (
      <article
        data-connector-event={placeholder ? undefined : event.eventID}
        data-storyboard-source-event={compact && sourceProjectID === null ? event.eventID : undefined}
        data-storyboard-project-event={compact && sourceProjectID !== null ? event.eventID : undefined}
        data-storyboard-project-id={compact && sourceProjectID !== null ? sourceProjectID : undefined}
        aria-hidden={placeholder || undefined}
        className={`event-card allocated-event${placeholder ? ' event-card-placeholder' : ''}${isManual ? ' manual-event' : ''}${isDragging ? ' dragging-preview' : ''}${compact ? ' storyboard-event-card' : ''}`}
        tabIndex={placeholder || !isManual ? undefined : 0}
        draggable={compact && !placeholder && !storyboardWritesDisabled}
        onDragStart={compact && !placeholder ? (dragEvent) => {
          setStoryboardDrag({ eventID: event.eventID, sourceProjectID })
          dragEvent.dataTransfer.effectAllowed = 'move'
          dragEvent.dataTransfer.setData('text/plain', event.eventID)
          dragEvent.dataTransfer.setData('application/x-loremanor-source-project', sourceProjectID ?? '')
        } : undefined}
        onDragEnd={compact ? () => setStoryboardDrag(null) : undefined}
        onPointerDown={placeholder || compact || !isManual ? undefined : (pointer) => startEventDrag(pointer, event)}
        onClick={placeholder || compact || !isManual ? undefined : (click) => {
          if ((click.target as HTMLElement).closest('button, a, input, textarea, select, video, .event-resize-handle')) return
          click.currentTarget.focus()
        }}
        onPaste={placeholder || compact || !isManual ? undefined : (pasteEvent) => void pasteImageToEvent(pasteEvent, event)}
        style={{
          ...(event.sourceType === 'VOD' && event.vodId ? { borderLeft: `4px solid ${getVodColor(event.vodId)}` } : {}),
          ...(vod?.thumbnailURL ? {
            backgroundImage: `linear-gradient(90deg, rgba(34, 32, 29, 0.30) 0%, rgba(34, 32, 29, 0.85) 55%, var(--panel-raised) 100%), url("${vod.thumbnailURL}")`,
          } : {}),
        }}
      >
        <span>{event.description}</span>
        {event.filepath && (
          <div className="event-card-media">
            {getMediaKind(event.filepath) === 'image' ? (
              <img
                className="event-card-image-preview"
                src={getMediaUrl(event.filepath, projectDirectory)}
                alt="Attached event image"
                loading="lazy"
                draggable={false}
              />
            ) : getMediaKind(event.filepath) === 'video' ? (
              <a className="event-media-link" href={getMediaUrl(event.filepath, projectDirectory)} target="_blank" rel="noreferrer">
                Open attached video
              </a>
            ) : (
              <span className="field-error">Unsupported media filepath.</span>
            )}
          </div>
        )}
        {isManual && !placeholder && !compact && (
          <p className="event-card-paste-hint">
            Focus this card and paste an image to attach or replace media.
          </p>
        )}
        <div className="event-card-meta">
          <time className="event-card-datetime" dateTime={event.datetime ?? undefined}>
            {getEventDateTimeLabel(event)}
          </time>
          {durationLabel && (
            <span className="event-card-duration" title="Clip duration">
              {durationLabel}
            </span>
          )}
          <div className="event-card-actions">
            {vod && (
              <a
                className="event-action-icon event-youtube-button"
                href={getTimestampedVideoUrl(vod.videoURL, event.starttime)}
                target="_blank"
                rel="noreferrer"
                tabIndex={placeholder ? -1 : undefined}
                aria-label={`Watch event at ${event.starttime}`}
                title={`Watch at ${event.starttime}`}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <rect x="2" y="5" width="20" height="14" rx="4" fill="currentColor" />
                  <path d="M10 9v6l5-3z" fill="#fff" />
                </svg>
              </a>
            )}
            {event.sourceType === 'VOD' && vod && (
              <button
                type="button"
                className={`event-action-icon event-download-button${downloadedClipEventIDs.has(event.eventID) ? ' is-downloaded' : ''}`}
                disabled={placeholder || eventWriteInProgress || !projectDirectory}
                aria-label={downloadedClipEventIDs.has(event.eventID) ? 'Re-download clip' : 'Download clip'}
                title={downloadingClipEventIDs.has(event.eventID)
                  ? 'Downloading clip…'
                  : downloadedClipEventIDs.has(event.eventID) ? 'Re-download clip' : 'Download clip'}
                onClick={() => void downloadClipForEvent(event)}
              >
                {downloadedClipEventIDs.has(event.eventID) ? (
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M20 7v5h-5" />
                    <path d="M20 12a8 8 0 1 1-2.34-5.66L20 9" />
                  </svg>
                ) : (
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                    <path d="m7 10 5 5 5-5" />
                    <path d="M12 15V3" />
                  </svg>
                )}
              </button>
            )}
            <button
              type="button"
              className="event-action-icon event-shorts-button"
              disabled={placeholder || eventWritesDisabled}
              aria-label="Shorts viable"
              aria-pressed={isShortsViable}
              title={isShortsViable ? 'Unmark as Shorts viable' : 'Mark as Shorts viable'}
              onClick={() => void saveEventChanges(events.map((item) => (
                item.eventID === event.eventID ? { ...item, shortsViable: !isShortsViable } : item
              )))}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path fill="currentColor" fillRule="evenodd" d="M17.77 10.32c1.96-1.06 2.7-3.53 1.65-5.5-1.05-1.96-3.5-2.7-5.46-1.64L6.23 7.35c-1.96 1.06-2.7 3.53-1.65 5.5.4.75 1 1.32 1.7 1.68l-.05.03c-1.96 1.06-2.7 3.53-1.65 5.5 1.05 1.96 3.5 2.7 5.46 1.64l7.73-4.17c1.96-1.06 2.7-3.53 1.65-5.5a4.04 4.04 0 0 0-1.7-1.68l.05-.03ZM10 9v7l6-3.5L10 9Z" />
              </svg>
            </button>
            <button
              type="button"
              className="event-action-icon"
              disabled={placeholder || eventWritesDisabled}
              aria-label="Edit event"
              title="Edit event"
              onClick={() => openEventDialog('edit', event)}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 20h9" />
                <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4Z" />
              </svg>
            </button>
            <button
              type="button"
              className="event-action-icon event-delete-button"
              disabled={placeholder || eventWritesDisabled}
              aria-label="Delete event"
              title="Delete event"
              onClick={() => openEventDialog('delete', event)}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M3 6h18" />
                <path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2" />
                <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                <path d="M10 11v6" />
                <path d="M14 11v6" />
              </svg>
            </button>
          </div>
        </div>
        {clipDownloadError?.eventID === event.eventID && (
          <p className="event-card-clip-error" role="alert">{clipDownloadError.message}</p>
        )}
        {!placeholder && !compact && displayedSpan !== 'devlog' && renderResizeHandle(event, 'left')}
        {!placeholder && !compact && displayedSpan !== 'story' && renderResizeHandle(event, 'right')}
      </article>
    )
  }

  const allocatedEvents = (() => {
    if (!dragState) return events
    const draggedEvent = events.find((item) => item.eventID === dragState.eventID)
    if (!draggedEvent) return events
    const otherEvents = events.filter((item) => item.eventID !== dragState.eventID)
    const previewDatetime = computeInsertionDatetime(
      otherEvents[dragState.targetIndex - 1],
      otherEvents[dragState.targetIndex],
    )
    const previewEvent: LoreEvent = { ...draggedEvent, datetime: previewDatetime }
    const reordered = [...otherEvents]
    reordered.splice(dragState.targetIndex, 0, previewEvent)
    return reordered
  })()

  return (
    <main className="workspace">
      <header className="topbar">
        <div className="brand">
          <img className="brand-mark" src="/src/assets/lore-manor-icon.svg" alt="" />
          <span>Lore Manor</span>
          {projectDirectory && (
            <>
              <span className="brand-project-separator" aria-hidden="true">|</span>
              <span className="brand-project-name" title={projectDirectory}>{getProjectName(projectDirectory)}</span>
            </>
          )}
        </div>
        <div className="topbar-actions">
          <button className="secondary-button" onClick={() => setShorts(!shorts)}>{shorts ? 'Events' : 'Shortform'}</button>
          <button className="secondary-button" type="button" onClick={() => { if (shorts) setShorts(false); setStoryboardView(true) }}>
            <span className="folder-icon" aria-hidden="true">⌑</span>
            Projects
            <span className="count">{videoProjects.length}</span>
          </button>
          <button className="icon-button" type="button" aria-label="Settings" onClick={openSettings}>⚙</button>
        </div>
      </header>

      {shorts !== null && <Shorts visible={shorts} key={projectDirectory} projectDirectory={projectDirectory} events={events} vods={vods} />}
      {!shorts && <div className="tracks" ref={tracksRef}>
        <ConnectorOverlay
          tracksRef={tracksRef}
          events={events}
          vods={vods}
          videoProjects={videoProjects}
          storyboardView={storyboardView}
          vodsLoading={vodsLoading}
          eventsLoading={eventsLoading}
          dragTarget={dragState?.targetIndex}
        />
        <section className="track channels-track" aria-labelledby="channels-heading">
          <div className="track-header">
            <div>
              <p className="track-kicker">Sources</p>
              <h1 id="channels-heading">Channels</h1>
            </div>
            <span className="count">{channels.length}</span>
          </div>
          <button className="add-button" type="button" onClick={() => {
            setChannelError('')
            setChannelFormOpen(true)
          }}>
            <span aria-hidden="true">+</span>
            Add channel
          </button>
          <div className={`track-scroll channel-scroll ${channels.length === 0 ? 'empty-scroll' : ''}`}>
            {channelsLoading ? (
              <div className="empty-state"><p>Loading channels…</p></div>
            ) : channelsLoadError ? (
              <div className="empty-state"><p className="field-error">{channelsLoadError}</p></div>
            ) : channels.length === 0 ? (
              <div className="empty-state">
                <div className="empty-icon channel-icon" aria-hidden="true">◉</div>
                <h2>No channels</h2>
                <p>Add a YouTube channel to start loading VODs.</p>
              </div>
            ) : channels.map((channel) => (
              <article className="channel-card" key={channel.channelURL}>
                <strong>{channel.channelName}</strong>
                <span>{channel.channelURL}</span>
                <button
                  className="channel-fetch-button"
                  type="button"
                  onClick={() => void fetchVodsForChannel(channel)}
                  disabled={!projectDirectory || Boolean(fetchingChannelURL) || vodsLoading}
                >
                  {fetchingChannelURL === channel.channelURL ? 'Fetching…' : 'Fetch VODs'}
                </button>
              </article>
            ))}
          </div>
        </section>

        <section className="track vods-track" aria-labelledby="vods-heading">
          <div className="track-header">
            <div>
              <p className="track-kicker">Library</p>
              <h1 id="vods-heading">VODs</h1>
            </div>
            <div className="vod-actions">
              <span className="count">{vods.length}</span>
            </div>
          </div>
          <div className={`track-scroll vod-scroll ${vods.length === 0 && !vodsFetchError && !vodsFetchNotice ? 'empty-scroll' : ''}`}>
            {vodsLoading ? (
              <div className="empty-state"><p>Loading VODs…</p></div>
            ) : vodsLoadError ? (
              <div className="empty-state"><p className="field-error" role="alert">{vodsLoadError}</p></div>
            ) : vods.length === 0 ? (
              <div className="empty-state">
                <div className="empty-icon" aria-hidden="true">
                  <span className="play-icon">▶</span>
                </div>
                <h2>No VODs yet</h2>
                <p>Add a channel, then fetch its available videos.</p>
              </div>
            ) : (
              vods.map((vod) => (
                <article
                  className="vod-card"
                  style={{ borderLeft: `4px solid ${getVodColor(vod.videoID)}` }}
                  key={vod.videoID}
                  data-connector-vod={vod.videoID}
                >
                  {vod.thumbnailURL && <img src={vod.thumbnailURL} alt="" loading="lazy" />}
                  <div className="vod-card-details">
                    <a href={vod.videoURL} target="_blank" rel="noreferrer">{vod.vodTitle}</a>
                    {vod.datetime && <time dateTime={vod.datetime}>{new Date(vod.datetime).toLocaleDateString()}</time>}
                    <button
                      className="channel-fetch-button event-extract-button"
                      type="button"
                      onClick={() => void extractEventsForVod(vod)}
                      disabled={eventWritesDisabled}
                    >
                      {extractingVideoID === vod.videoID ? extractionStatus || 'Extracting…' : 'Extract events'}
                    </button>
                    {vod.extractedEvents && (
                      <button
                        className="channel-fetch-button vod-remove-events-button"
                        type="button"
                        onClick={() => openRemoveVodEventsDialog(vod)}
                        disabled={eventWritesDisabled}
                      >
                        Remove all events
                      </button>
                    )}
                  </div>
                  {vodIdsWithEvents.has(vod.videoID) && (
                    <span
                      className="vod-card-event-dot"
                      style={{ backgroundColor: getVodColor(vod.videoID) }}
                      aria-hidden="true"
                    />
                  )}
                </article>
              ))
            )}
            {(vodsFetchError || vodsFetchNotice) && (
              <p className={vodsFetchError ? 'field-error vod-fetch-message' : 'vod-fetch-notice'} role={vodsFetchError ? 'alert' : 'status'}>
                {vodsFetchError || vodsFetchNotice}
              </p>
            )}
            {(eventExtractionError || eventExtractionNotice) && (
              <p className={eventExtractionError ? 'field-error vod-fetch-message' : 'vod-fetch-notice'} role={eventExtractionError ? 'alert' : 'status'}>
                {eventExtractionError || eventExtractionNotice}
              </p>
            )}
          </div>
        </section>

        <section className="track events-track" aria-labelledby="events-heading">
          <div className="track-header events-header">
            <div>
              <p className="track-kicker">{storyboardView ? 'Video planning' : 'Timeline'}</p>
              <h1 id="events-heading">{storyboardView ? 'Storyboard' : 'Events'}</h1>
            </div>
            <div className="event-actions">
              <div className="view-toggle-group" role="group" aria-label="Event view">
                <button
                  type="button"
                  className={`view-toggle${!storyboardView ? ' active' : ''}`}
                  aria-pressed={!storyboardView}
                  onClick={() => setStoryboardView(false)}
                >
                  Timeline
                </button>
                <button
                  type="button"
                  className={`view-toggle${storyboardView ? ' active' : ''}`}
                  aria-pressed={storyboardView}
                  onClick={() => setStoryboardView(true)}
                >
                  Storyboard
                </button>
              </div>
              <button
                className="add-event-button"
                type="button"
                disabled={eventWritesDisabled}
                onClick={() => openAddEventDialog(undefined, events[0])}
              >
                <span aria-hidden="true">+</span>
                Add event
              </button>
            </div>
          </div>

          {eventSaveError && !eventDialog && (
            <p className="field-error event-save-error" role="alert">{eventSaveError}</p>
          )}
          {clipDownloadStatusError && (
            <p className="field-error event-save-error" role="alert">
              Unable to check downloaded clips: {clipDownloadStatusError}
            </p>
          )}
          {storyboardView ? (
            <div className="storyboard-content">
              {storyboardError && <p className="field-error storyboard-error" role="alert">{storyboardError}</p>}
              <div className="storyboard-toolbar">
                <div>
                  <strong>Event library</strong>
                  <span>Chronological · drag moments into a video row</span>
                </div>
                <button
                  type="button"
                  className="add-button storyboard-add-project"
                  onClick={() => {
                    setStoryboardError('')
                    setVideoProjectFormOpen((isOpen) => !isOpen)
                  }}
                  disabled={storyboardWritesDisabled}
                >
                  <span aria-hidden="true">+</span>
                  New video
                </button>
              </div>
              {videoProjectFormOpen && (
                <form className="storyboard-project-form" onSubmit={(submitEvent) => void createVideoProject(submitEvent)}>
                  <label>
                    Video name
                    <input
                      value={videoProjectNameDraft}
                      onChange={(changeEvent) => setVideoProjectNameDraft(changeEvent.target.value)}
                      placeholder="e.g. The beginning"
                      disabled={videoProjectSaving}
                      autoFocus
                      required
                    />
                  </label>
                  <label>
                    Type
                    <select
                      value={videoProjectTypeDraft}
                      onChange={(changeEvent) => setVideoProjectTypeDraft(changeEvent.target.value as VideoProject['projectType'])}
                      disabled={videoProjectSaving}
                    >
                      <option value="Storyline">Storyline</option>
                      <option value="Devlog">Devlog</option>
                    </select>
                  </label>
                  <button className="save-button" type="submit" disabled={storyboardWritesDisabled}>
                    {videoProjectSaving ? 'Saving…' : 'Create video'}
                  </button>
                  <button
                    className="clear-button"
                    type="button"
                    onClick={() => setVideoProjectFormOpen(false)}
                    disabled={videoProjectSaving}
                  >
                    Cancel
                  </button>
                </form>
              )}
              <div className="storyboard-source-row">
                <div
                  className="storyboard-lane-scroll"
                  onDragOver={(dragEvent) => dragEvent.preventDefault()}
                  onDrop={(dropEvent) => void dropStoryboardEvent(dropEvent, null)}
                >
                  {eventsLoading ? (
                    <p className="storyboard-message">Loading events…</p>
                  ) : eventsLoadError ? (
                    <p className="storyboard-message field-error" role="alert">{eventsLoadError}</p>
                  ) : events.length === 0 ? (
                    <p className="storyboard-message">Extracted and manually added events will appear here.</p>
                  ) : (
                    <div className="storyboard-card-row">
                      {sortEventsOldestFirst(events).map((event) => (
                        <div
                          className="storyboard-card-shell"
                          key={event.eventID}
                          onDragOver={(dragEvent) => dragEvent.preventDefault()}
                          onDrop={(dropEvent) => void dropStoryboardEvent(dropEvent, null)}
                        >
                          {renderEventCard(event, false, true)}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
              <div className="storyboard-projects">
                {videoProjectsLoading ? (
                  <p className="storyboard-message">Loading video projects…</p>
                ) : videoProjectsLoadError ? (
                  <p className="storyboard-message field-error" role="alert">{videoProjectsLoadError}</p>
                ) : videoProjects.length === 0 ? (
                  <div className="storyboard-empty">
                    <h2>No video rows yet</h2>
                    <p>Create a video project, then drag events from the library into its row.</p>
                  </div>
                ) : videoProjects.map((videoProject) => {
                  const projectEvents = videoProject.eventIDs
                    .map((eventID) => eventsById.get(eventID))
                    .filter((event): event is LoreEvent => Boolean(event))
                  return (
                    <section className="storyboard-project-row" key={videoProject.projectID}>
                      <div className="storyboard-project-heading">
                        {editingVideoProjectID === videoProject.projectID ? (
                          <form
                            className="storyboard-project-title-form"
                            onSubmit={(submitEvent) => void saveVideoProjectTitle(submitEvent, videoProject)}
                          >
                            <input
                              aria-label={`Title for ${videoProject.projectName}`}
                              value={videoProjectTitleDraft}
                              onChange={(changeEvent) => setVideoProjectTitleDraft(changeEvent.target.value)}
                              disabled={videoProjectSaving}
                              autoFocus
                              required
                            />
                            <button className="save-button" type="submit" disabled={storyboardWritesDisabled}>
                              {videoProjectSaving ? 'Saving…' : 'Save'}
                            </button>
                            <button
                              className="clear-button"
                              type="button"
                              onClick={() => {
                                setEditingVideoProjectID(null)
                                setVideoProjectTitleDraft('')
                              }}
                              disabled={videoProjectSaving}
                            >
                              Cancel
                            </button>
                          </form>
                        ) : (
                          <>
                            <strong>{videoProject.projectName}</strong>
                            <button
                              className="secondary-button storyboard-project-edit-title"
                              type="button"
                              aria-label={`Edit title for ${videoProject.projectName}`}
                              onClick={() => {
                                setStoryboardError('')
                                setVideoProjectTitleDraft(videoProject.projectName)
                                setEditingVideoProjectID(videoProject.projectID)
                              }}
                              disabled={storyboardWritesDisabled}
                            >
                              Edit title
                            </button>
                          </>
                        )}
                        <span>{videoProject.projectType}</span>
                        <span className="count">{projectEvents.length}</span>
                      </div>
                      <div
                        className={`storyboard-lane-scroll project-lane${storyboardDrag ? ' accepting-drops' : ''}`}
                        onDragOver={(dragEvent) => dragEvent.preventDefault()}
                        onDrop={(dropEvent) => void dropStoryboardEvent(dropEvent, videoProject.projectID)}
                      >
                        {projectEvents.length === 0 ? (
                          <p className="storyboard-message">Drop events here to start this video.</p>
                        ) : (
                          <div className="storyboard-card-row">
                            {projectEvents.map((event, index) => (
                              <div
                                className="storyboard-card-shell"
                                key={`${videoProject.projectID}-${event.eventID}`}
                                onDragOver={(dragEvent) => dragEvent.preventDefault()}
                                onDrop={(dropEvent) => void dropStoryboardEvent(dropEvent, videoProject.projectID, index)}
                              >
                                {renderEventCard(event, false, true, videoProject.projectID)}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </section>
                  )
                })}
              </div>
            </div>
          ) : (
          <div className="events-content">
            <div className="allocation-column allocation-lanes" aria-label="Event allocation lanes" role="group">
              <div className="allocation-headers">
                {EVENT_LANES.map((trackName) => (
                  <div className="allocation-header" key={trackName}>
                    <span>{trackName}</span>
                    <span className="count">
                      {events.filter((event) => getEventSpan(event) === 'both' || getEventSpan(event) === trackName.toLowerCase()).length}
                    </span>
                  </div>
                ))}
              </div>
              <div className="track-scroll event-scroll">
                {eventsLoading ? (
                  <div className="empty-state events-empty"><p>Loading events…</p></div>
                ) : eventsLoadError ? (
                  <div className="empty-state events-empty"><p className="field-error" role="alert">{eventsLoadError}</p></div>
                ) : allocatedEvents.length === 0 ? (
                  <div className="empty-state events-empty">
                    <div className="empty-icon timeline-icon" aria-hidden="true">⋮</div>
                    <h2>No events</h2>
                    <p>Extracted moments and manually added events will appear here.</p>
                  </div>
                ) : (
                  <div className={`allocation-grid${dragState ? ' is-dragging' : ''}`} ref={allocationGridRef}>
                    <div className="event-insert-divider">
                      <button
                        type="button"
                        className="event-insert-button"
                        disabled={eventWritesDisabled || Boolean(dragState)}
                        aria-label="Add manual event at the top of the timeline"
                        title="Add manual event at the top of the timeline"
                        onClick={() => openAddEventDialog()}
                      >
                        <span aria-hidden="true">+</span>
                      </button>
                    </div>
                    {allocatedEvents.map((event, index) => {
                      const span = getEventSpan(event)
                      const isDraggingRow = dragState?.eventID === event.eventID
                      return (
                        <Fragment key={event.eventID}>
                          <div
                            className={`allocation-row${span === 'both' ? ' spanning' : ''}${isDraggingRow ? ' dragging-row' : ''}`}
                            ref={(element) => {
                              if (element) eventRowRefs.current.set(event.eventID, element)
                              else eventRowRefs.current.delete(event.eventID)
                            }}
                          >
                            <div className="allocation-slot">
                              {span === 'devlog' ? renderEventCard(event) : renderEventCard(event, true)}
                            </div>
                            <div className="allocation-slot">
                              {span === 'story' ? renderEventCard(event) : renderEventCard(event, true)}
                            </div>
                            {span === 'both' && (
                              <div className="allocation-span-overlay">{renderEventCard(event)}</div>
                            )}
                          </div>
                          {index < allocatedEvents.length - 1 && (
                            <div className="event-insert-divider">
                              <button
                                type="button"
                                className="event-insert-button"
                                disabled={eventWritesDisabled || Boolean(dragState)}
                                aria-label="Add manual event between these events"
                                title="Add manual event here"
                                onClick={() => openAddEventDialog(allocatedEvents[index], allocatedEvents[index + 1])}
                              >
                                <span aria-hidden="true">+</span>
                              </button>
                            </div>
                          )}
                        </Fragment>
                      )
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>
          )}
        </section>
      </div>}

      {settingsOpen && (
        <div className="modal-backdrop" role="presentation" onMouseDown={() => setSettingsOpen(false)}>
          <section
            className="settings-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="settings-heading"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="settings-header">
              <div>
                <p className="track-kicker">Configuration</p>
                <h2 id="settings-heading">Settings</h2>
              </div>
              <button className="icon-button" type="button" aria-label="Close settings" onClick={() => setSettingsOpen(false)}>×</button>
            </div>
            <form className="settings-form" onSubmit={saveProjectDirectory}>
              <label htmlFor="project-directory">Project directory</label>
              <p className="field-description">The Windows folder containing this project's JSON, captions, and videos.</p>
              <input
                id="project-directory"
                type="text"
                value={directoryDraft}
                onChange={(event) => {
                  setDirectoryDraft(event.target.value)
                  setDirectoryError('')
                }}
                placeholder="C:\\Users\\Name\\LoreManor"
                autoComplete="off"
                aria-describedby={directoryError ? 'directory-error' : undefined}
                required
              />
              {directoryError && <p className="field-error" id="directory-error">{directoryError}</p>}
              <div className="settings-actions">
                <button className="clear-button" type="button" onClick={clearProjectDirectory} disabled={!projectDirectory || eventWriteInProgress}>Clear</button>
                <button className="save-button" type="submit" disabled={eventWriteInProgress}>Save directory</button>
              </div>
            </form>
            <form className="settings-form settings-key-form" onSubmit={saveGeminiApiKey}>
              <label htmlFor="gemini-api-key">Gemini API key</label>
              <p className="field-description">
                Stored as a local, unencrypted file in this project's <code>.loremanor</code> folder, not in browser storage. The key file is excluded from Git.
              </p>
              <input
                id="gemini-api-key"
                type="password"
                value={geminiApiKeyDraft}
                onChange={(event) => {
                  setGeminiApiKeyDraft(event.target.value)
                  setGeminiApiKeyNotice('')
                  setGeminiApiKeyError('')
                }}
                autoComplete="new-password"
                spellCheck={false}
                placeholder={geminiApiKeyConfigured ? 'Enter a new key to replace the saved key' : 'Enter your Gemini API key'}
                disabled={!projectDirectory || geminiApiKeyLoading}
              />
              {geminiApiKeyLoading && <p className="field-description" role="status">Checking or updating the project key…</p>}
              {geminiApiKeyError && <p className="field-error" role="alert">{geminiApiKeyError}</p>}
              {geminiApiKeyNotice && <p className="field-description" role="status">{geminiApiKeyNotice}</p>}
              <div className="settings-actions">
                <button className="clear-button" type="button" onClick={clearGeminiApiKey} disabled={geminiApiKeyLoading || (!geminiApiKeyConfigured && !legacyGeminiApiKey)}>Remove key</button>
                <button className="save-button" type="submit" disabled={!projectDirectory || geminiApiKeyLoading || !geminiApiKeyDraft.trim()}>Save key</button>
              </div>
            </form>
          </section>
        </div>
      )}

      {eventDialog && (
        <dialog
          ref={eventDialogRef}
          className="settings-dialog event-dialog"
          aria-labelledby="event-dialog-heading"
          onClose={() => {
            setEventDialog(null)
            setEventSaveError('')
          }}
          onCancel={(event) => {
            if (eventSaving) event.preventDefault()
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return
            event.preventDefault()
            if (!eventSaving) event.currentTarget.close()
          }}
        >
          <div className="settings-header">
            <div>
              <p className="track-kicker">Timeline</p>
              <h2 id="event-dialog-heading">
                {eventDialog.mode === 'add'
                  ? 'Add event'
                  : eventDialog.mode === 'edit'
                    ? 'Edit event'
                    : eventDialog.mode === 'delete-vod-events'
                      ? 'Remove all VOD events'
                      : 'Delete event'}
              </h2>
            </div>
          </div>
          <form className="settings-form" onSubmit={(event) => void submitEventDialog(event)}>
            {eventDialog.mode === 'add' || eventDialog.mode === 'edit' ? (
              <>
                <label htmlFor="event-description">Description</label>
                <textarea
                  id="event-description"
                  ref={descriptionInputRef}
                  rows={5}
                  defaultValue={descriptionDraft}
                  disabled={eventSaving}
                  onPaste={(eventDialog.mode === 'add' && newEventSourceType === 'manual') ||
                    editedEvent?.sourceType === 'manual'
                    ? (pasteEvent) => void pasteImageToEvent(pasteEvent)
                    : undefined}
                  required
                />
                {eventDialog.mode === 'add' && (
                  <>
                    <label htmlFor="event-source-type">Source type</label>
                    <select
                      id="event-source-type"
                      value={newEventSourceType}
                      disabled={eventSaving}
                      onChange={(event) => {
                        const sourceType = event.target.value
                        if (sourceType === 'manual' || sourceType === 'Discord' || sourceType === 'VOD') {
                          setNewEventSourceType(sourceType)
                          if (sourceType !== 'manual') setFilepathDraft('')
                        }
                      }}
                    >
                      <option value="manual">Manual</option>
                      <option value="Discord">Discord</option>
                      <option value="VOD">VOD</option>
                    </select>
                  </>
                )}
                {((eventDialog.mode === 'add' && newEventSourceType !== 'VOD') ||
                  editedEvent?.sourceType === 'manual') && (
                  <>
                    <label htmlFor="event-datetime">Date and time</label>
                    <input
                      id="event-datetime"
                      type="datetime-local"
                      value={datetimeDraft ?? getLocalDatetimeInputValue(
                        eventDialog.mode === 'add' ? eventDialog.datetime : editedEvent?.datetime ?? null,
                      )}
                      disabled={eventSaving}
                      onChange={(event) => setDatetimeDraft(event.target.value)}
                    />
                  </>
                )}
                {eventDialog.mode === 'add' && newEventSourceType === 'VOD' && (
                  <>
                    <label htmlFor="event-vod">VOD</label>
                    <select
                      id="event-vod"
                      value={newEventVodID}
                      disabled={eventSaving}
                      onChange={(event) => setNewEventVodID(event.target.value)}
                      required
                    >
                      <option value="">Select a VOD</option>
                      {vods.map((vod) => (
                        <option key={vod.videoID} value={vod.videoID}>{vod.vodTitle}</option>
                      ))}
                    </select>
                    <label htmlFor="event-starttime">Start time (HH:MM:SS.mmm)</label>
                    <input
                      id="event-starttime"
                      type="text"
                      placeholder="00:00:00.000"
                      value={newEventStarttime}
                      disabled={eventSaving}
                      onChange={(event) => setNewEventStarttime(event.target.value)}
                      required
                    />
                    <label htmlFor="event-endtime">End time (HH:MM:SS.mmm)</label>
                    <input
                      id="event-endtime"
                      type="text"
                      placeholder="00:00:10.000"
                      value={newEventEndtime}
                      disabled={eventSaving}
                      onChange={(event) => setNewEventEndtime(event.target.value)}
                      required
                    />
                    <p className="field-description">
                      The event date and time are based on the VOD start time and this start offset.
                    </p>
                  </>
                )}
                {((eventDialog.mode === 'add' && newEventSourceType === 'manual') ||
                  editedEvent?.sourceType === 'manual') && (
                  <>
                    <label htmlFor="event-filepath">Media filepath (optional)</label>
                    <input
                      id="event-filepath"
                      type="text"
                      value={filepathDraft}
                      placeholder="C:\path\to\image.png"
                      disabled={eventSaving}
                      onChange={(event) => setFilepathDraft(event.target.value)}
                      onPaste={(pasteEvent) => void pasteImageToEvent(pasteEvent)}
                    />
                    <p className="field-description">
                      Paste an image here, in the description, or onto the event card to save it in this project.
                    </p>
                  </>
                )}
              </>
            ) : eventDialog.mode === 'delete-vod-events' ? (
              <p className="field-description">
                Remove all {events.filter((item) => item.sourceType === 'VOD' && item.vodId === eventDialog.videoID).length} events from{' '}
                <strong>{vodForEventDialog?.vodTitle ?? 'this VOD'}</strong>? This cannot be undone. Source files and clips will not be deleted.
              </p>
            ) : (
              <>
                <p className="field-description">Delete this event from the timeline? Source files and clips will not be deleted.</p>
                <p className="event-description">{descriptionDraft}</p>
              </>
            )}
            {eventSaveError && <p className="field-error" role="alert">{eventSaveError}</p>}
            <div className="settings-actions">
              <button className="clear-button" type="button" onClick={() => eventDialogRef.current?.close()} disabled={eventSaving}>Cancel</button>
              <button className="save-button" type="submit" disabled={eventWritesDisabled}>
                {eventSaving
                  ? 'Saving...'
                  : eventDialog.mode === 'add'
                    ? 'Add event'
                    : eventDialog.mode === 'edit'
                      ? 'Save changes'
                      : eventDialog.mode === 'delete-vod-events'
                        ? 'Remove all events'
                        : 'Delete event'}
              </button>
            </div>
          </form>
        </dialog>
      )}

      {channelFormOpen && (
        <div className="modal-backdrop" role="presentation" onMouseDown={() => setChannelFormOpen(false)}>
          <section
            className="settings-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="add-channel-heading"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="settings-header">
              <div>
                <p className="track-kicker">Sources</p>
                <h2 id="add-channel-heading">Add channel</h2>
              </div>
              <button className="icon-button" type="button" aria-label="Close add channel" onClick={() => setChannelFormOpen(false)}>×</button>
            </div>
            <form className="settings-form" onSubmit={addChannel}>
              <label htmlFor="channel-url">YouTube channel URL</label>
              <p className="field-description">The channel name is inferred from the URL when possible; you can override it below.</p>
              <input
                id="channel-url"
                type="url"
                value={channelUrlDraft}
                onChange={(event) => {
                  setChannelUrlDraft(event.target.value)
                  setChannelError('')
                }}
                placeholder="https://www.youtube.com/@channel"
                autoComplete="url"
                required
              />
              <label className="channel-name-label" htmlFor="channel-name">Channel name <span>(optional)</span></label>
              <input
                id="channel-name"
                type="text"
                value={channelNameDraft}
                onChange={(event) => setChannelNameDraft(event.target.value)}
                placeholder={getChannelNameFromUrl(channelUrlDraft) || 'Inferred from channel URL'}
                autoComplete="off"
              />
              {!projectDirectory && (
                <p className="field-error">Set the project directory in Settings before saving a channel.</p>
              )}
              {channelError && <p className="field-error" role="alert">{channelError}</p>}
              <div className="settings-actions">
                <button className="clear-button" type="button" onClick={() => setChannelFormOpen(false)}>Cancel</button>
                <button className="save-button" type="submit" disabled={channelSaving || channelsLoading || Boolean(channelsLoadError)}>
                  {channelSaving ? 'Saving…' : 'Save channel'}
                </button>
              </div>
              {!projectDirectory && (
                <button className="settings-link-button" type="button" onClick={() => {
                  setChannelFormOpen(false)
                  openSettings()
                }}>Open Settings</button>
              )}
            </form>
          </section>
        </div>
      )}
    </main>
  )
}

export default App
