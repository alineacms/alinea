import type {ComponentType} from 'react'
import type {Entry} from './Entry.js'

export type Preview = boolean | ComponentType<{entry: Entry}>

export interface PreviewPayload {
  payload: string
}

export interface EntryPreview {
  entry: Entry
  /**
   * Show the entry as its published version, as a share link shows the
   * latest draft of an entry to visitors who see the rest of the site
   * published
   */
  asPublished?: boolean
}

export type PreviewRequest = PreviewPayload | EntryPreview

export interface PreviewUpdate {
  locale: string | null
  entryId: string
  contentHash: string
  status: string
  patch: Uint8Array
}

export interface PreviewMetadata {
  title: string
  description?: string
  language?: string
  robots?: string
  canonical?: string
  'og:url'?: string
  'og:site_name'?: string
  'og:title'?: string
  'og:description'?: string
  'og:image'?: string
  'og:image:width'?: string
  'og:image:height'?: string
  'twitter:card'?: string
  'twitter:title'?: string
  'twitter:image'?: string
  'twitter:image:width'?: string
  'twitter:image:height'?: string
}
