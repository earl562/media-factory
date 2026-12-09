import type { ApiCandidate, ApiChannel } from "../domain/api-schema"

export const formatViewers = (value: number): string => new Intl.NumberFormat("en-US").format(value)

export const formatWindow = (candidate: ApiCandidate): string =>
  `${formatTimestamp(candidate.windowStartSeconds)}-${formatTimestamp(candidate.windowEndSeconds)}`

export const formatChannelStatus = (channel: ApiChannel): string => {
  if (channel.permissionStatus !== "granted") {
    return "Permission pending"
  }
  return channel.isLive ? "Live" : "Offline"
}

const formatTimestamp = (seconds: number): string => {
  const minutes = Math.floor(seconds / 60)
  const remainder = seconds % 60
  return `${minutes}:${String(remainder).padStart(2, "0")}`
}

export const escapeHtml = (value: string): string =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;")
