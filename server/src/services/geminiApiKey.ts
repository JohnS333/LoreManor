import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { validateProjectDirectory } from './persistence.js'

const SETTINGS_DIRECTORY = '.loremanor'
const API_KEY_FILE = 'gemini-api-key'
const SETTINGS_GITIGNORE_FILE = '.gitignore'

export class GeminiApiKeyValidationError extends Error {}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

const isMissingFileError = (error: unknown) =>
  isRecord(error) && error.code === 'ENOENT'

const getSettingsDirectory = (projectDirectory: string) =>
  path.win32.join(projectDirectory, SETTINGS_DIRECTORY)

const getApiKeyFilePath = (projectDirectory: string) =>
  path.win32.join(getSettingsDirectory(projectDirectory), API_KEY_FILE)

const readStoredApiKey = async (projectDirectory: string) => {
  try {
    const apiKey = await readFile(getApiKeyFilePath(projectDirectory), 'utf8')
    return apiKey.trim() || null
  } catch (error) {
    if (isMissingFileError(error)) return null
    throw error
  }
}

export async function getGeminiApiKeyStatus(projectDirectoryInput: unknown): Promise<boolean> {
  const projectDirectory = await validateProjectDirectory(projectDirectoryInput)
  return Boolean(await readStoredApiKey(projectDirectory))
}

export async function getGeminiApiKey(projectDirectoryInput: unknown): Promise<string | null> {
  const projectDirectory = await validateProjectDirectory(projectDirectoryInput)
  return readStoredApiKey(projectDirectory)
}

export async function saveGeminiApiKey(
  projectDirectoryInput: unknown,
  apiKeyInput: unknown,
): Promise<void> {
  const projectDirectory = await validateProjectDirectory(projectDirectoryInput)
  if (typeof apiKeyInput !== 'string' || !apiKeyInput.trim()) {
    throw new GeminiApiKeyValidationError('Enter a Gemini API key.')
  }

  const settingsDirectory = getSettingsDirectory(projectDirectory)
  await mkdir(settingsDirectory, { recursive: true })

  const gitignorePath = path.win32.join(settingsDirectory, SETTINGS_GITIGNORE_FILE)
  let gitignore = ''
  try {
    gitignore = await readFile(gitignorePath, 'utf8')
  } catch (error) {
    if (!isMissingFileError(error)) throw error
  }

  if (!gitignore.split(/\r?\n/).some((line) => line.trim() === API_KEY_FILE)) {
    const separator = gitignore && !gitignore.endsWith('\n') ? '\n' : ''
    await writeFile(gitignorePath, `${gitignore}${separator}${API_KEY_FILE}\n`, 'utf8')
  }

  const apiKeyFilePath = getApiKeyFilePath(projectDirectory)
  const temporaryPath = `${apiKeyFilePath}.${process.pid}.${randomUUID()}.tmp`
  try {
    await writeFile(temporaryPath, apiKeyInput.trim(), { encoding: 'utf8', mode: 0o600 })
    await rename(temporaryPath, apiKeyFilePath)
  } catch (error) {
    await unlink(temporaryPath).catch((cleanupError: unknown) => {
      if (!isMissingFileError(cleanupError)) throw cleanupError
    })
    throw error
  }
}

export async function removeGeminiApiKey(projectDirectoryInput: unknown): Promise<void> {
  const projectDirectory = await validateProjectDirectory(projectDirectoryInput)
  try {
    await unlink(getApiKeyFilePath(projectDirectory))
  } catch (error) {
    if (!isMissingFileError(error)) throw error
  }
}

