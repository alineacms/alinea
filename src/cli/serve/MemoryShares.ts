import type {EntryShare, ShareStore} from '#/core/Share.js'

/** Share links of the dev server, kept until it stops */
export class MemoryShares implements ShareStore {
  #shares = new Map<string, EntryShare>()

  async getShare(
    entryId: string,
    locale: string | null
  ): Promise<EntryShare | undefined> {
    for (const share of this.#shares.values())
      if (share.entryId === entryId && share.locale === locale) return share
  }

  async findShare(id: string): Promise<EntryShare | undefined> {
    return this.#shares.get(id)
  }

  async storeShare(share: EntryShare): Promise<void> {
    await this.removeShare(share.entryId, share.locale)
    this.#shares.set(share.id, share)
  }

  async removeShare(entryId: string, locale: string | null): Promise<void> {
    const share = await this.getShare(entryId, locale)
    if (share) this.#shares.delete(share.id)
  }
}
