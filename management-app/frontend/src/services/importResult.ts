// The result of a backup import, kept across the full page load that follows it.
const KEY = 'backup-import-result'

export function saveImportResult(message: string) {
  try {
    sessionStorage.setItem(KEY, message)
  } catch {
    // Storage is blocked: the import still worked, only its summary is lost.
  }
}

export function readImportResult(): string | null {
  try {
    return sessionStorage.getItem(KEY)
  } catch {
    return null
  }
}

export function clearImportResult() {
  try {
    sessionStorage.removeItem(KEY)
  } catch {
    // Nothing was stored.
  }
}
