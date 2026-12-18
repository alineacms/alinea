import {Config} from '#/core/Config.js'
import type {EntryShare} from '#/core/Share.js'
import {shareUrl} from '#/core/Share.js'
import {atom} from 'jotai'
import {clientAtom, configAtom} from './core.js'

export interface ShareTarget {
  entryId: string
  locale: string | null
}

/** The share link of an entry, loaded before its dialog opens */
export const loadShareAtom = atom(
  null,
  (get, _set, {entryId, locale}: ShareTarget) =>
    get(clientAtom).getShare(entryId, locale)
)

export const createShareAtom = atom(
  null,
  (get, _set, {entryId, locale}: ShareTarget) =>
    get(clientAtom).createShare(entryId, locale)
)

export const removeShareAtom = atom(
  null,
  (get, _set, {entryId, locale}: ShareTarget) =>
    get(clientAtom).removeShare(entryId, locale)
)

/** Formats the url visitors open, which the handler of the site answers */
export const shareUrlAtom = atom(get => {
  const config = get(configAtom)
  const handlerUrl = new URL(
    Config.handlerUrl(config),
    Config.baseUrl(config) ??
      (typeof location === 'undefined' ? 'http://localhost' : location.href)
  )
  return (share: EntryShare) => shareUrl(handlerUrl, share)
})
