import type {EntryShare} from '#/core/Share.js'
import {shareUrl} from '#/core/Share.js'
import {atom} from 'jotai'
import {handlerUrlAtom} from './core.js'

/** Formats the url visitors open, which the handler of the site answers */
export const shareUrlAtom = atom(get => {
  const handlerUrl = get(handlerUrlAtom)
  return (share: EntryShare) => shareUrl(handlerUrl, share)
})
