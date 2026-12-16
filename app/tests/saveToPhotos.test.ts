import { describe, it, expect } from 'vitest'
import { renderPage } from '@ipp/core'
import { h } from 'preact'
import { Gallery, GalleryProps } from '../src/view/gallery'
import { fileNameFor } from '../src/client/save-to-photos'

/*
  "Save to Photos" shares originals through the OS share sheet. iOS decides
  whether to offer "Save Image" / "Save Video" from the file extension, so the
  shared file must always carry one. The selection toolbar button is rendered
  hidden and only revealed by the client where file sharing works.
*/

describe('save to photos filename', () => {
  it('keeps a real filename that already has an extension', () => {
    expect(fileNameFor({ id: 'a', downloadFilename: 'IMG_0001.HEIC' }, 'image/heic')).toBe('IMG_0001.HEIC')
  })

  it('adds an extension from the MIME type when the filename has none', () => {
    expect(fileNameFor({ id: 'a', downloadFilename: 'holiday' }, 'image/jpeg')).toBe('holiday.jpg')
    expect(fileNameFor({ id: 'a', downloadFilename: 'clip' }, 'video/quicktime')).toBe('clip.mov')
  })

  it('falls back to the asset id when there is no filename yet', () => {
    expect(fileNameFor({ id: 'abc', downloadFilename: '' }, 'image/png; charset=binary')).toBe('abc.png')
  })

  it('leaves an unknown type without an invented extension', () => {
    expect(fileNameFor({ id: 'abc', downloadFilename: '' }, 'application/octet-stream')).toBe('abc')
  })
})

function galleryProps (overrides: Partial<GalleryProps> = {}): GalleryProps {
  return {
    items: [{ id: 'a', type: 'IMAGE', previewUrl: '/p', thumbnailUrl: '/t', downloadFilename: 'photo.jpg' }],
    title: 'Test gallery',
    description: '',
    publicBaseUrl: 'https://example.com',
    path: '/share/k',
    showDownloadZip: true,
    showTitle: false,
    lightboxConfig: { showArrows: true, showDownload: true, mobileArrows: false, autoPlayVideos: false },
    metadataConfig: { descriptionInCaption: false, descriptionInSidebar: false, sidebarHasContent: false, locationWebLink: false },
    groupByDate: false,
    ...overrides
  }
}

const saveButton = (html: string) => html.match(/<button id="select-save-photos"[^>]*>/)?.[0]

describe('save to photos toolbar button', () => {
  it('is rendered hidden for the client to reveal when downloads are allowed', () => {
    const html = renderPage(h(Gallery, galleryProps()))
    expect(saveButton(html)).toContain(' hidden')
  })

  it('is not rendered when downloads are off', () => {
    const html = renderPage(h(Gallery, galleryProps({ showDownloadZip: false })))
    expect(saveButton(html)).toBeUndefined()
  })
})
