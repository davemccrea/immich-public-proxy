// "Save to Photos" through the Download button. On touch devices that can
// share files (iPhone, iPad, Android) a tap on Download fetches the original,
// spinning the icon meanwhile, and hands it to the OS share sheet via
// `navigator.share({ files })`. There "Save Image" / "Save Video" puts it in
// Apple Photos (Google Photos and so on on Android); a plain download would
// land in Files / Downloads instead.
//
// Browsers only allow `navigator.share` shortly after a tap, and fetching a
// full-size original can outlast that, so the icon shows what a tap does:
// download icon until the original is fetched, then the share icon, which
// shares from the cache at once. The current lightbox image and selected
// images are prefetched, so they usually show the share icon already.
// Anything that can't be shared falls back to the normal download.

import { state } from './state.js'
import type { GalleryItem } from '../shared/types.js'

// How long a slide must stay current before its original is prefetched, so
// swiping quickly through an album doesn't pull every original.
const PREFETCH_DWELL_MS = 800
// Cap on files shared at once. Each is held in memory as a Blob, and iOS gets
// unreliable with very large batches. Bigger selections download as a zip.
export const MAX_SHARE_FILES = 30

// MDI icons, swapped into the button's own <svg> so it keeps its sizing.
const ICON_PATH = {
  // download (same as ICON_DOWNLOAD / the toolbar's)
  idle: 'M5,20H19V18H5M19,9H15V3H9V9H5L12,16L19,9Z',
  // loading: an arc, spun by CSS
  busy: 'M12,4V2A10,10 0 0,0 2,12H4A8,8 0 0,1 12,4Z',
  // export-variant: the iOS-style share glyph
  share: 'M12,1L8,5H11V14H13V5H16M18,23H6C4.89,23 4,22.1 4,21V9A2,2 0 0,1 6,7H9V9H6V21H18V9H15V7H18A2,2 0 0,1 20,9V21A2,2 0 0,1 18,23Z'
}
const LABEL = { idle: 'Download', busy: 'Downloading…', share: 'Save to Photos' }
type Mode = keyof typeof ICON_PATH

let supported: boolean | null = null

/**
 * True on touch devices that can share files through the OS share sheet.
 * Desktop keeps Download as a plain download. Probed once with a dummy image.
 */
export function shareInsteadOfDownload (): boolean {
  if (supported !== null) return supported
  try {
    const probe = new File([new Uint8Array([0xff, 0xd8, 0xff])], 'probe.jpg', { type: 'image/jpeg' })
    supported = window.matchMedia('(pointer: coarse)').matches &&
      typeof navigator.share === 'function' &&
      typeof navigator.canShare === 'function' &&
      navigator.canShare({ files: [probe] })
  } catch (e) {
    supported = false
  }
  return supported
}

// In-flight or settled fetches, and the subset that has resolved (readable
// synchronously inside a click handler without awaiting).
// ponytail: fetched files stay cached for the page's life; evict old ones if memory bites on iOS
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
  try {
    if (!navigator.canShare({ files })) return 'failed'
    await navigator.share({ files })
    return 'shared'
  } catch (e) {
    const name = (e as DOMException)?.name
    if (name === 'AbortError') return 'cancelled'
    // The tap expired while fetching: the files are cached now, so the
    // next tap can share synchronously.
    if (name === 'NotAllowedError') return 'needs-tap'
    return 'failed'
  }
}

// ----- the button ------------------------------------------------------------

// The icon says what a tap does: download icon while the original isn't
// fetched yet, spinner while fetching, share icon once it's cached (a tap
// then opens the share sheet straight away).

interface ShareButton {
  busy: boolean
  getItems: () => GalleryItem[]
  // Bumped when the slide or selection changes, so a fetch that finishes
  // afterwards doesn't touch the button.
  generation: number
}
const buttons = new WeakMap<HTMLElement, ShareButton>()

function setMode (el: HTMLElement, mode: Mode) {
  el.querySelector('svg path')?.setAttribute('d', ICON_PATH[mode])
  el.classList.toggle('ipp-spin', mode === 'busy')
  el.setAttribute('aria-busy', String(mode === 'busy'))
  el.setAttribute('aria-label', LABEL[mode])
  el.setAttribute('title', LABEL[mode])
}

const cachedFiles = (items: GalleryItem[]) => items.map(it => ready.get(it.id))
const allCached = (items: GalleryItem[]) =>
  items.length > 0 && items.length <= MAX_SHARE_FILES && cachedFiles(items).every(Boolean)

/** Show the icon for the current items' state. */
function sync (el: HTMLElement) {
  const b = buttons.get(el)
  if (!b) return
  setMode(el, b.busy ? 'busy' : allCached(b.getItems()) ? 'share' : 'idle')
}

/** The slide or selection changed: drop any in-flight work's claim and re-sync. */
function changed (el: HTMLElement) {
  const b = buttons.get(el)
  if (!b) return
  b.generation++
  b.busy = false
  sync(el)
}

/** Start fetching images' originals; the button flips to share when they land. Videos can be huge: skipped. */
function prefetch (el: HTMLElement, items: GalleryItem[]) {
  const b = buttons.get(el)
  if (!b || items.length > MAX_SHARE_FILES) return
  const generation = b.generation
  const images = items.filter(it => it.downloadUrl && it.type === 'IMAGE')
  if (!images.length) return
  Promise.all(images.map(fetchFile)).then(() => { if (generation === b.generation) sync(el) })
}

/**
 * Make `el` (a Download button) share instead where that's supported.
 * `getItems` gives what a tap should save; `download` is the plain download,
 * used when sharing isn't possible. Registered before any other click
 * handler, so it can stop them.
 */
function interceptDownload (el: HTMLElement, getItems: () => GalleryItem[], download: () => void) {
  if (!shareInsteadOfDownload()) return
  const b: ShareButton = { busy: false, getItems, generation: 0 }
  buttons.set(el, b)
  el.addEventListener('click', async e => {
    const items = getItems()
    if (!items.length || items.length > MAX_SHARE_FILES) return // let the normal download run
    e.preventDefault()
    e.stopImmediatePropagation()
    if (b.busy) return

    // Cached: share now, inside the tap. The icon stays "share".
    if (allCached(items)) {
      if (await shareFiles(cachedFiles(items) as File[]) === 'failed') download()
      return
    }

    const generation = b.generation
    b.busy = true
    sync(el)
    const files = (await Promise.all(items.map(fetchFile))).filter((f): f is File => !!f)
    if (generation !== b.generation) return
    b.busy = false
    sync(el)
    if (files.length !== items.length) {
      download()
      return
    }
    // Probably too late for this tap, but try: short fetches still make it.
    // If not, the share icon now showing invites the second tap.
    if (await shareFiles(files) === 'failed') download()
  })
}

// ----- lightbox ----------------------------------------------------------------

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type PswpInstance = any

/** Wire the lightbox Download button (an <a download>); call from its onInit before other listeners. */
export function setupLightboxDownload (link: HTMLAnchorElement, pswp: PswpInstance) {
  const current = () => state.items[pswp.currIndex]
  interceptDownload(link, () => (current()?.downloadUrl ? [current()] : []), () => {
    // A fresh anchor: clicking `link` again would be intercepted.
    const a = document.createElement('a')
    a.href = link.href
    a.download = link.download
    document.body.appendChild(a)
    a.click()
    a.remove()
  })
  if (!buttons.has(link)) return
  let dwell: ReturnType<typeof setTimeout> | undefined
  const onSlide = () => {
    changed(link)
    clearTimeout(dwell)
    const index = pswp.currIndex
    dwell = setTimeout(() => { if (pswp.currIndex === index && current()) prefetch(link, [current()]) }, PREFETCH_DWELL_MS)
  }
  onSlide()
  pswp.on('change', onSlide)
  pswp.on('destroy', () => clearTimeout(dwell))
}

// ----- selection toolbar -----------------------------------------------------

/** Wire the selection toolbar's Download button; call before its own click listener is added. */
export function setupSelectionDownload (btn: HTMLButtonElement, download: () => void) {
  const selected = () => state.items.filter(it => state.selected.has(it.id) && it.downloadUrl)
  interceptDownload(btn, selected, download)
}

/** Call whenever the selection changes: re-syncs the icon, prefetches the new selection. */
export function onSelectionChanged (btn: HTMLElement | null) {
  if (!btn || !buttons.has(btn)) return
  changed(btn)
  prefetch(btn, state.items.filter(it => state.selected.has(it.id)))
}
