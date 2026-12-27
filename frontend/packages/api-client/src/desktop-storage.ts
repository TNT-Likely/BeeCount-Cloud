/**
 * Storage namespaces used by the desktop shell.
 *
 * A desktop Gateway exposes every Cloud through the same local origin. The
 * instance id therefore has to be part of browser storage keys, otherwise
 * switching between Local and Remote instances can reuse a token or sync
 * cursor from another Cloud.
 */
const INSTANCE_ID_KEY = 'beecount.desktop.active_instance_id'

function readInstanceId(): string | null {
  if (typeof window === 'undefined') return null
  try {
    const value = window.localStorage.getItem(INSTANCE_ID_KEY)?.trim()
    return value || null
  } catch {
    return null
  }
}

export function getDesktopInstanceId(): string | null {
  return readInstanceId()
}

export function setDesktopInstanceId(instanceId: string | null): void {
  if (typeof window === 'undefined') return
  try {
    if (instanceId?.trim()) {
      window.localStorage.setItem(INSTANCE_ID_KEY, instanceId.trim())
    } else {
      window.localStorage.removeItem(INSTANCE_ID_KEY)
    }
  } catch {
    // Private mode or a full storage quota should not block the app shell.
  }
}

export function desktopStorageKey(kind: string, apiBase: string): string {
  const instanceId = readInstanceId()
  if (instanceId) return `beecount.desktop.${instanceId}.${kind}`
  return `beecount.web.${kind}.${apiBase}`
}

export { INSTANCE_ID_KEY }
