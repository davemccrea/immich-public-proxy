import { describe, it, expect } from 'vitest'
import { fileNameFor } from '../src/client/save-to-photos'

/*
  "Save to Photos" shares originals through the OS share sheet. iOS decides
  whether to offer "Save Image" / "Save Video" from the file extension, so the
  shared file must always carry one.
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
