export function makeRoomCode() {
  return Math.random().toString(36).slice(2, 6).toUpperCase() + '-' +
    Math.random().toString(36).slice(2, 6).toUpperCase()
}

export function getRoomCode() {
  const match = window.location.pathname.match(/^\/room\/([A-Z0-9-]+)$/i)
  return match?.[1]?.toUpperCase() || null
}

export function isHttpUrl(value) {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:'
  } catch {
    return false
  }
}

export function isDirectVideoUrl(value) {
  try {
    const path = new URL(value).pathname.toLowerCase()
    return ['.mp4', '.webm', '.ogg', '.m4v'].some(ext => path.endsWith(ext))
  } catch {
    return false
  }
}

export function formatTime(seconds = 0) {
  if (!Number.isFinite(seconds)) return '0:00'
  const total = Math.floor(seconds)
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}
