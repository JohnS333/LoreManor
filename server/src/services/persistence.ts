import { isOneDrivePath, localPath, portablePath } from './oneDrive.js'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, stat, rename, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type {
  ShortformProject,
  AllocationTrack,
  Channel,
  LoreEvent,
  PersistedData,
  PersistenceCollection,
  SavePersistenceResponse,
  VideoProject,
  Vod,
} from '../../../shared/types/api.js'

const FILE_NAMES: Record<PersistenceCollection, string> = {
  channels: 'channels.json',
  vods: 'vods.json',
  events: 'events.json',
  allocationTracks: 'allocation-tracks.json',
  shortformProjects: 'shortformProjects.json',
  projects: 'videoprojects.json',
}

const LEGACY_PROJECTS_FILE_NAME = 'projects.json'

const pendingWrites = new Map<string, Promise<void>>()

export class PersistenceValidationError extends Error {}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string')

const isChannel = (value: unknown): value is Channel =>
  isRecord(value) && typeof value.channelURL === 'string' && typeof value.channelName === 'string'

const isVod = (value: unknown): value is Vod =>
  isRecord(value) &&
  typeof value.videoID === 'string' &&
  typeof value.videoURL === 'string' &&
  typeof value.datetime === 'string' &&
  typeof value.vodTitle === 'string' &&
  typeof value.thumbnailURL === 'string' &&
  typeof value.extractedEvents === 'boolean'

const isLoreEvent = (value: unknown): value is LoreEvent =>
  isRecord(value) &&
  typeof value.eventID === 'string' &&
  (value.sourceType === 'VOD' || value.sourceType === 'manual' || value.sourceType === 'Discord') &&
  (typeof value.vodId === 'string' || value.vodId === null) &&
  (typeof value.datetime === 'string' || value.datetime === null) &&
  typeof value.starttime === 'string' &&
  typeof value.endtime === 'string' &&
  typeof value.description === 'string' &&
  (value.filepath === undefined ||
    (value.sourceType === 'manual' && typeof value.filepath === 'string' &&
      (value.filepath === '' || path.win32.isAbsolute(value.filepath) || isOneDrivePath(portablePath(value.filepath))))) &&
  (typeof value.shortsViable === 'boolean' || value.shortsViable === null) &&
  isStringArray(value.allocatedTracks) &&
  isStringArray(value.projectAllocations)

const isAllocationTrack = (value: unknown): value is AllocationTrack =>
  typeof value === 'string' && value.trim().length > 0

const isVideoProject = (value: unknown): value is VideoProject =>
  isRecord(value) &&
  typeof value.projectID === 'string' &&
  typeof value.projectName === 'string' &&
  (value.projectType === 'Storyline' || value.projectType === 'Devlog') &&
  isStringArray(value.eventIDs)

const validators: { [K in PersistenceCollection]: (value: unknown) => value is PersistedData[K][number] } = {
  channels: isChannel,
  vods: isVod,
  events: isLoreEvent,
  allocationTracks: isAllocationTrack,
  projects: isVideoProject,
  shortformProjects: (v: unknown): v is ShortformProject =>
    isRecord(v) && typeof v.projectID === 'string' && /^(?:[a-f0-9]{8}|short-[a-f0-9-]{36})$/.test(v.projectID) &&
    typeof v.projectName === 'string' && !!v.projectName.trim() &&
    typeof v.creativeDirection === 'string' && ['Auto', 'Editing', 'Published'].includes(String(v.status)) &&
    isStringArray(v.referencedEvents) && new Set(v.referencedEvents).size === v.referencedEvents.length,
}

export const isPersistenceCollection = (value: string): value is PersistenceCollection =>
  Object.hasOwn(FILE_NAMES, value)

export const validateProjectDirectory = async (projectDirectory: unknown) => {
  if (typeof projectDirectory !== 'string') {
    throw new PersistenceValidationError('projectDirectory must be an absolute Windows path.')
  }

  const directory = localPath(projectDirectory)
  if (!directory) throw new PersistenceValidationError('Check the Windows path or configure OneDrive on this computer.')

  let directoryStats
  try {
    directoryStats = await stat(directory)
  } catch (error) {
    if (isRecord(error) && error.code === 'ENOENT') {
      throw new PersistenceValidationError('The project directory does not exist.')
    }
    throw error
  }

  if (!directoryStats.isDirectory()) {
    throw new PersistenceValidationError('The project directory path is not a directory.')
  }

  return path.win32.normalize(directory)
}

const validateData = <K extends PersistenceCollection>(collection: K, data: unknown): PersistedData[K] => {
  if (!Array.isArray(data) || !data.every(validators[collection])) {
    throw new PersistenceValidationError(`Invalid data for ${collection}.`)
  }
  return data as PersistedData[K]
}

const writeAtomically = async (filePath: string, data: unknown) => {
  const temporaryPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`

  try {
    await writeFile(temporaryPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
    await rename(temporaryPath, filePath)
  } catch (error) {
    await unlink(temporaryPath).catch((cleanupError: unknown) => {
      if (!isRecord(cleanupError) || cleanupError.code !== 'ENOENT') throw cleanupError
    })
    throw error
  }
}

const enqueueWrite = async (filePath: string, data: unknown) => {
  const previousWrite = pendingWrites.get(filePath) ?? Promise.resolve()
  const currentWrite = previousWrite.catch(() => undefined).then(() => writeAtomically(filePath, data))
  pendingWrites.set(filePath, currentWrite)

  try {
    await currentWrite
  } finally {
    if (pendingWrites.get(filePath) === currentWrite) pendingWrites.delete(filePath)
  }
}

function portableEvents(events: LoreEvent[]) {
  return events.map(event => event.filepath ? { ...event, filepath: portablePath(event.filepath) } : event)
}

export async function saveCollection<K extends PersistenceCollection>(
  collection: K,
  projectDirectory: unknown,
  data: unknown,
): Promise<SavePersistenceResponse> {
  const directory = await validateProjectDirectory(projectDirectory)
  const validatedData = validateData(collection, data)
  const fileName = FILE_NAMES[collection]
  if (collection === 'shortformProjects') {
    const projects = validatedData as ShortformProject[]
    if (new Set(projects.map(p => p.projectID)).size !== projects.length) {
      throw new PersistenceValidationError('Duplicate shortform project ID.')
    }
    for (const project of projects) {
      await mkdir(path.join(directory, 'shortformVideos', project.projectID), { recursive: true })
    }
  }
  await enqueueWrite(path.win32.join(directory, fileName),
    collection === 'events' ? portableEvents(validatedData as LoreEvent[]) : validatedData)
  if (collection === 'projects') {
    try {
      await unlink(path.win32.join(directory, LEGACY_PROJECTS_FILE_NAME))
    } catch (error) {
      if (!isRecord(error) || error.code !== 'ENOENT') throw error
    }
  }

  return {
    collection,
    fileName,
    itemCount: validatedData.length,
    savedAt: new Date().toISOString(),
  }
}

export async function loadCollection<K extends PersistenceCollection>(
  collection: K,
  projectDirectory: unknown,
): Promise<PersistedData[K]> {
  const directory = await validateProjectDirectory(projectDirectory)
  const fileName = FILE_NAMES[collection]
  const filePath = path.win32.join(directory, fileName)
  let contents: string
  let sourceFileName = fileName

  try {
    contents = await readFile(filePath, 'utf8')
  } catch (error) {
    if (!isRecord(error) || error.code !== 'ENOENT') throw error
    if (collection !== 'projects') return [] as PersistedData[K]

    sourceFileName = LEGACY_PROJECTS_FILE_NAME
    try {
      contents = await readFile(path.win32.join(directory, sourceFileName), 'utf8')
    } catch (legacyError) {
      if (isRecord(legacyError) && legacyError.code === 'ENOENT') return [] as PersistedData[K]
      throw legacyError
    }
  }

  let data: unknown
  try {
    data = JSON.parse(contents.replace(/^\uFEFF/, ''))
  } catch {
    throw new Error(`Persisted file ${sourceFileName} contains invalid JSON.`)
  }

  const compatibleData = collection === 'vods' && Array.isArray(data)
    ? data.map((item) =>
      isRecord(item) && item.extractedEvents === undefined
        ? { ...item, extractedEvents: false }
        : item,
    )
    : data

  if (!Array.isArray(compatibleData) || !compatibleData.every(validators[collection])) {
    throw new Error(`Persisted file ${sourceFileName} has an invalid data format.`)
  }

  return (collection === 'events' ? portableEvents(compatibleData as LoreEvent[]) : compatibleData) as PersistedData[K]
}

export const saveChannels = (projectDirectory: unknown, data: unknown) =>
  saveCollection('channels', projectDirectory, data)

export const saveVods = (projectDirectory: unknown, data: unknown) =>
  saveCollection('vods', projectDirectory, data)

export const saveEvents = (projectDirectory: unknown, data: unknown) =>
  saveCollection('events', projectDirectory, data)

export const saveAllocationTracks = (projectDirectory: unknown, data: unknown) =>
  saveCollection('allocationTracks', projectDirectory, data)

export const saveProjects = (projectDirectory: unknown, data: unknown) =>
  saveCollection('projects', projectDirectory, data)
