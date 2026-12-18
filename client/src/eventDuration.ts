import type { LoreEvent } from '../../shared/types/api'

export const parseTimestampSeconds = (timestamp: string) => {
  const hmsMatch = /^(\d+):([0-5]\d):([0-5]\d)(?:\.(\d+))?$/.exec(timestamp.trim())
  if (hmsMatch) {
    const [, hours, minutes, seconds, fraction] = hmsMatch
    const totalSeconds = Number(hours) * 3600 + Number(minutes) * 60 +
      Number(seconds) + (fraction ? Number(`0.${fraction}`) : 0)
    return Number.isFinite(totalSeconds) ? totalSeconds : null
  }

  const msMatch = /^(\d+):([0-5]\d)(?:\.(\d+))?$/.exec(timestamp.trim())
  if (msMatch) {
    const [, minutes, seconds, fraction] = msMatch
    const totalSeconds = Number(minutes) * 60 + Number(seconds) + (fraction ? Number(`0.${fraction}`) : 0)
    return Number.isFinite(totalSeconds) ? totalSeconds : null
  }

  return null
}

export const getEventDurationLabel = (event: LoreEvent) => {
  const startSeconds = parseTimestampSeconds(event.starttime)
  const endSeconds = parseTimestampSeconds(event.endtime)
  if (startSeconds === null || endSeconds === null) return null

  const totalSeconds = Math.round(endSeconds - startSeconds)
  if (totalSeconds < 0) return null

  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60

  if (hours > 0) return seconds > 0 ? `${hours}h ${minutes}m ${seconds}s` : `${hours}h ${minutes}m`
  if (minutes > 0) return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`
  return `${seconds}s`
}
