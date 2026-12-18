import type {Entry} from './Entry.js'

/** Holds the share link a visitor opened, see `EntryShare` */
export const shareCookieName = '@a/s'

/**
 * A link that shows the latest draft of an entry to anyone who has it, without
 * an account. There is at most one per translation of an entry, it stays valid
 * until it is removed.
 */
export interface EntryShare {
  /** The secret the link carries */
  id: string
  entryId: string
  locale: string | null
  /** When the link was made, in milliseconds */
  createdAt: number
  /** The name or email of the user who made it */
  createdBy?: string
}

/** What a share link shows: the latest draft of its entry */
export interface SharedEntry {
  share: EntryShare
  entry: Entry
}

/** Where a backend keeps the share links */
export interface ShareStore {
  getShare(
    entryId: string,
    locale: string | null
  ): Promise<EntryShare | undefined>
  /** The share a link carries */
  findShare(id: string): Promise<EntryShare | undefined>
  storeShare(share: EntryShare): Promise<void>
  removeShare(entryId: string, locale: string | null): Promise<void>
}

/** The share links of entries, seen from the dashboard */
export interface SharesApi {
  getShare(
    entryId: string,
    locale: string | null
  ): Promise<EntryShare | undefined>
  /** Makes the link of an entry, or answers the one it has */
  createShare(entryId: string, locale: string | null): Promise<EntryShare>
  removeShare(entryId: string, locale: string | null): Promise<void>
}

/** An unguessable id for a share link */
export function createShareId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(18))
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_')
}

/** The url a share link opens, served by the handler */
export function shareUrl(handlerUrl: URL, share: EntryShare): string {
  const url = new URL(handlerUrl)
  url.search = ''
  url.searchParams.set('share', share.id)
  return url.href
}
