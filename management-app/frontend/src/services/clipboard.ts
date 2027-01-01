export function copyTextToClipboard(text: string): Promise<void> {
  let clipboardWrite: Promise<void> | undefined
  try {
    clipboardWrite = navigator.clipboard?.writeText(text)
  } catch {
    clipboardWrite = undefined
  }

  const fallbackCopied = copyWithExecCommand(text)
  if (clipboardWrite) {
    return clipboardWrite.catch((error: unknown) => {
      if (fallbackCopied) return
      throw error
    })
  }
  return fallbackCopied ? Promise.resolve() : Promise.reject(new Error('Clipboard access is unavailable.'))
}

function copyWithExecCommand(text: string): boolean {
  const focused = document.activeElement
  const input = document.createElement('textarea')
  input.value = text
  input.setAttribute('readonly', '')
  input.style.position = 'fixed'
  input.style.opacity = '0'
  document.body.append(input)
  input.select()
  input.setSelectionRange(0, text.length)
  try {
    return document.execCommand('copy')
  } catch {
    return false
  } finally {
    input.remove()
    // Selecting the textarea took the focus; without this, keyboard users get thrown out of an open dialog.
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true })
  }
}

/** Copies a canvas as a PNG. Needs a secure context; there is no fallback for images. */
export async function copyCanvasToClipboard(canvas: HTMLCanvasElement): Promise<void> {
  const png = new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Could not render the image.'))), 'image/png')
  })
  // Safari only allows the write during the click, so it gets the pending image rather than awaiting it first.
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })])
}
