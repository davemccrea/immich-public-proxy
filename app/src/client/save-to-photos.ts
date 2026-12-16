// "Save to Photos": hands the original file(s) to the OS share sheet via the
// Web Share API (`navigator.share({ files })`). On iOS / iPadOS / macOS Safari
// the sheet offers "Save Image" / "Save Video", which writes straight into
// Apple Photos; on Android it offers Google Photos, Gallery and so on. A plain
// download can't do this: it lands in Files / Downloads instead.
//
// Browsers only allow `navigator.share` during a user gesture, and fetching a
// full-size original can outlast that. So files are fetched ahead of time
// where cheap (the current lightbox image, after a short dwell) and cached.
// If the gesture still expires mid-fetch, the button switches to a "ready"
// state and the next tap shares instantly from the cache.

import { state } from './state.js'
import type { GalleryItem } from '../shared/types.js'

// How long a slide must stay current before its original is prefetched, so
// swiping quickly through an album doesn't pull every original.
const PREFETCH_DWELL_MS = 800
// Cap on files shared from the selection toolbar at once. Each is held in
// memory as a Blob, and iOS gets unreliable with very large batches.
export const MAX_SHARE_FILES = 30

const BUSY_CLASS = 'ipp-share--busy'
const READY_CLASS = 'ipp-share--ready'

let supported: boolean | null = null

/**
 * True when this browser can share files through the OS share sheet.
 * Probed once with a tiny dummy image.
 */
export function canShareFiles (): boolean {
  if (supported !== null) return supported
  try {
    const probe = new File([new Uint8Array([0xff, 0xd8, 0xff])], 'probe.jpg', { type: 'image/jpeg' })
    supported = typeof navigator.share === 'function' &&
      typeof navigator.canShare === 'function' &&
      navigator.canShare({ files: [probe] })
  } catch (e) {
    supported = false
  }
  return supported
}

// In-flight or settled fetches, and the subset that has resolved (readable
// synchronously inside a click handler without awaiting).
const pending = new Map<string, Promise<File | null>>()
const ready = new Map<string, File>()

const EXT_BY_TYPE: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
  'video/mp4': 'mp4',
  'video/quicktime': 'mov'
}

/**
 * Pick a filename for the shared file. iOS uses the extension to decide
 * whether the sheet offers "Save Image" / "Save Video", so make sure one is
 * there even when the real filename hasn't loaded (lazy album items).
 */
export function fileNameFor (item: Pick<GalleryItem, 'id' | 'downloadFilename'>, mime: string): string {
  const name = (item.downloadFilename || '').trim()
  if (/\.[a-z0-9]{2,5}$/i.test(name)) return name
  const ext = EXT_BY_TYPE[mime.split(';')[0].trim().toLowerCase()]
  return (name || item.id) + (ext ? '.' + ext : '')
}

function fetchFile (item: GalleryItem): Promise<File | null> {
  const cached = pending.get(item.id)
  if (cached) return cached
  if (!item.downloadUrl) return Promise.resolve(null)
  const promise = fetch(item.downloadUrl)
    .then(res => (res.ok ? res.blob() : null))
    .then(blob => {
      if (!blob) return null
      const type = blob.type || (item.type === 'VIDEO' ? 'video/mp4' : 'image/jpeg')
      const file = new File([blob], fileNameFor(item, type), { type })
      ready.set(item.id, file)
      return file
    })
    .catch(() => null)
    .then(file => {
      // Let a failed fetch be retried on the next tap.
      if (!file) pending.delete(item.id)
      return file
    })
  pending.set(item.id, promise)
  return promise
}

type ShareResult = 'shared' | 'cancelled' | 'needs-tap' | 'failed'

async function shareFiles (files: File[]): Promise<ShareResult> {
  if (!files.length) return 'failed'
  try {
    if (!navigator.canShare({ files })) return 'failed'
    await navigator.share({ files })
    return 'shared'
  } catch (e) {
    const name = (e as DOMException)?.name
    if (name === 'AbortError') return 'cancelled'
    // Gesture expired while fetching: the files are cached now, so the next
    // tap can share synchronously.
    if (name === 'NotAllowedError') return 'needs-tap'
    return 'failed'
  }
}

function setButtonState (el: HTMLElement, mode: 'idle' | 'busy' | 'ready', idleLabel: string) {
  el.classList.toggle(BUSY_CLASS, mode === 'busy')
  el.classList.toggle(READY_CLASS, mode === 'ready')
  el.setAttribute('aria-busy', mode === 'busy' ? 'true' : 'false')
  const label = mode === 'busy' ? 'Preparing…' : mode === 'ready' ? 'Tap again to save' : idleLabel
  el.setAttribute('aria-label', label)
  el.setAttribute('title', label)
}

/**
 * Share the given items. Uses already-fetched files synchronously when every
 * one is cached (keeps the user gesture), otherwise fetches then tries.
 */
async function shareItems (items: GalleryItem[], el: HTMLElement, idleLabel: string, isCurrent: () => boolean) {
  const cached = items.map(it => ready.get(it.id))
  if (cached.every(Boolean)) {
    const result = await shareFiles(cached as File[])
    setButtonState(el, 'idle', idleLabel)
    if (result === 'failed') alert('Sorry, this browser could not save these files.')
    return
  }
  setButtonState(el, 'busy', idleLabel)
  const files = (await Promise.all(items.map(fetchFile))).filter((f): f is File => !!f)
  if (!isCurrent()) return
  if (files.length !== items.length) {
    setButtonState(el, 'idle', idleLabel)
    alert('Sorry, some files could not be loaded. Please try again.')
    return
  }
  const result = await shareFiles(files)
  if (!isCurrent()) return
  if (result === 'needs-tap') setButtonState(el, 'ready', idleLabel)
  else {
    setButtonState(el, 'idle', idleLabel)
    if (result === 'failed') alert('Sorry, this browser could not save these files.')
  }
}

// ----- lightbox button -----------------------------------------------------

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type LightboxInstance = any
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type PswpInstance = any

const LIGHTBOX_LABEL = 'Save to Photos'

/**
 * Register the lightbox "Save to Photos" button. Caller gates on downloads
 * being allowed; this additionally no-ops where file sharing isn't supported.
 */
export function registerSaveToPhotosButton (lightbox: LightboxInstance, icon: string) {
  if (!canShareFiles()) return
  lightbox.on('uiRegister', () => {
    lightbox.pswp.ui.registerElement({
      name: 'save-photos-button',
      order: 7,
      isButton: true,
      ariaLabel: LIGHTBOX_LABEL,
      html: icon,
      onInit: (el: HTMLElement, pswp: PswpInstance) => {
        let dwell: ReturnType<typeof setTimeout> | undefined
        const update = () => {
          clearTimeout(dwell)
          const index = pswp.currIndex
          const item = state.items[index]
          el.hidden = !item?.downloadUrl
          setButtonState(el, 'idle', LIGHTBOX_LABEL)
          // Prefetch images only: videos can be very large.
          if (item?.downloadUrl && item.type === 'IMAGE' && !pending.has(item.id)) {
            dwell = setTimeout(() => {
              if (pswp.currIndex === index) fetchFile(item)
            }, PREFETCH_DWELL_MS)
          }
        }
        el.addEventListener('click', () => {
          if (el.classList.contains(BUSY_CLASS)) return
          const index = pswp.currIndex
          const item = state.items[index]
          if (!item?.downloadUrl) return
          shareItems([item], el, LIGHTBOX_LABEL, () => pswp.currIndex === index)
        })
        update()
        pswp.on('change', update)
        pswp.on('destroy', () => clearTimeout(dwell))
        // The real filename may arrive after open (lazy album items).
        state.slideRefreshers.push(() => { el.hidden = !state.items[pswp.currIndex]?.downloadUrl })
      }
    })
  })
}

// ----- selection toolbar button --------------------------------------------

const TOOLBAR_LABEL = 'Save selected to Photos'
let selectionGeneration = 0

/** Call whenever the selection changes so stale "ready" states reset. */
export function onSelectionChanged (btn: HTMLElement | null) {
  selectionGeneration++
  if (btn) setButtonState(btn, 'idle', TOOLBAR_LABEL)
}

/**
 * Wire the selection toolbar's "Save to Photos" button. It is rendered
 * hidden and only revealed where file sharing works.
 */
export function setupSaveSelectedButton (btn: HTMLButtonElement | null) {
  if (!btn || !canShareFiles()) return
  btn.hidden = false
  btn.addEventListener('click', () => {
    if (btn.classList.contains(BUSY_CLASS)) return
    const items = state.items.filter(it => state.selected.has(it.id) && it.downloadUrl)
    if (!items.length) return
    if (items.length > MAX_SHARE_FILES) {
      alert(`Please select up to ${MAX_SHARE_FILES} items to save to Photos at once, or use Download for more.`)
      return
    }
    const generation = selectionGeneration
    shareItems(items, btn, TOOLBAR_LABEL, () => generation === selectionGeneration)
  })
}
