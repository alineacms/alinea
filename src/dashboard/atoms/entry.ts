import {JsonLoader} from '#/backend/loader/JsonLoader.js'
import {Config} from '#/core/Config.js'
import {isEntryConflict} from '#/core/db/EntryConflictError.js'
import {dataWithoutAliases} from '#/core/db/EntryAliases.js'
import type {EntryReference} from '#/core/db/EntryReference.js'
import {Entry, EntryStatus, entryStatuses} from '#/core/Entry.js'
import type {Order} from '#/core/Graph.js'
import {createRecord, parseRecord} from '#/core/EntryRecord.js'
import {
  EntrySchedule,
  type ScheduleAction,
  type ScheduleStatus
} from '#/core/EntrySchedule.js'
import {Field} from '#/core/Field.js'
import {getRoot, getType, getWorkspace} from '#/core/Internal.js'
import {mediaAltText} from '#/core/media/MediaAltField.js'
import {MediaLocation} from '#/core/media/MediaLocation.js'
import {FileData} from '#/core/media/MediaTypes.js'
import {Permission} from '#/core/Role.js'
import type {EntryShare} from '#/core/Share.js'
import {Root} from '#/core/Root.js'
import {createFilePatch} from '#/core/source/FilePatch.js'
import {Type, type EntryDefaultView} from '#/core/Type.js'
import {assert} from '#/core/util/Assert.js'
import {entries, fromEntries} from '#/core/util/Objects.js'
import {join} from '#/core/util/Paths.js'
import {slugify} from '#/core/util/Slugs.js'
import {
  type FieldValidationError,
  policyFieldOptions,
  validateEntry
} from '#/core/Validation.js'
import {PathField} from '#/field/path/PathField.js'
import {encodePreviewPayload} from '#/preview/PreviewPayload.js'
import {parents} from '#/query.js'
import {Atom, atom, Getter, Setter} from 'jotai'
import {unwrap} from 'jotai/utils'
import pLimit from 'p-limit'
import {hasUncommittedAtom} from './activity.js'
import {
  clientAtom,
  configAtom,
  graphAtom,
  handlerUrlAtom,
  localAtom
} from './core.js'
import type {ResolvedEditorImage} from './editor.js'
import {type EntryMerge, entryMerge, linkedIds} from './entryMerge.js'
import {entryRevisionAtom, shaAtom} from './graph.js'
import {linkedEntryVersions, pickLinkedEntry} from './linked.js'
import {getPreviewToken, retryPreviewToken} from './preview.js'
import {
  equal,
  type MergeChoice,
  ReactiveNode,
  rebasedEdits,
  rebaseValue
} from './ReactiveNode.js'
import {requestUploadsAtom} from './upload.js'
import {canShareEntriesAtom, policyAtom, userAtom} from './user.js'
import {atomWithPending, dispense, loader} from './utils.js'
import {keptEditsAtom} from './version.js'

export interface EntryScheduling {
  action: ScheduleAction
  /** Unknown when the backend could not tell */
  status?: ScheduleStatus
}

interface EntryData {
  id: string
  type: string
  parentId: string | null
  workspace: string
  root: string
  hasChildren: boolean
  parents: Array<{
    id: string
    path: string
    type: string
    status: EntryStatus
    main: boolean
  }>
  entries: Array<Entry>
}

export interface EntryReferences {
  references: Array<EntryReferenceWithSource>
  /** Links from versions the user can not read, without their contents */
  hidden: Array<EntryReference>
  total: number
}

export interface EntryReferenceWithSource {
  reference: EntryReference
  source: EntryReferenceSource
}

export interface EntryReferenceSource {
  id: string
  title: string
  type: string
  workspace: string
  root: string
  locale: string | null
  status: EntryStatus
  path: string
  url: string
}

const selection = {
  id: Entry.id,
  type: Entry.type,
  parentId: Entry.parentId,
  workspace: Entry.workspace,
  root: Entry.root,
  parents: parents({
    select: {
      id: Entry.id,
      path: Entry.path,
      type: Entry.type,
      status: Entry.status,
      main: Entry.main
    }
  })
}

/** Edits that conflict with a version saved meanwhile, see `#save` */
export interface EntryConflict {
  node: ReactiveNode<object>
  status: 'draft' | 'published'
  loaded: Record<string, unknown>
  mine: Record<string, unknown>
  theirs: Record<string, unknown>
  /** The file hash of the version saved meanwhile */
  fileHash: string
  merge: EntryMerge
}

export type SelectedVersion =
  | {type: 'status'; status: EntryStatus}
  | {type: 'history'; file: string; ref: string}

/**
 * A path that was not edited follows the field it is made from, the title by
 * default, so a translation gets the path of its own title
 */
function withPath(type: Type, value: Record<string, unknown>) {
  const field = Type.field(type, 'path')
  if (value.path !== undefined || !(field instanceof PathField)) return value
  const source = value[Field.options(field).from ?? 'title']
  const path = typeof source === 'string' ? slugify(source) : ''
  return path ? {...value, path} : value
}

function prepareData(get: Getter, node: ReactiveNode<object>, type: Type) {
  const current = get(node.value) as Record<string, unknown>
  return {checkpoint: current, data: withPath(type, current)}
}

/** The paths of the values both changed since the checkpoint */
function conflicts(checkpoint: unknown, mine: unknown, theirs: unknown) {
  const paths = Array<Array<string>>()
  rebaseValue(checkpoint, mine, theirs, paths)
  return paths
}

interface SavedVersion {
  data: object
  fileHash: string
}

/** The base of edits known to be made on a version that was replaced since */
const supersededBase = 'superseded'

// Errors passed from a worker keep their name, not their class
function isPendingMutation(error: unknown) {
  return error instanceof Error && error.name === 'PendingMutationError'
}

/** The node holding the edits of an entry, kept in one store */
interface KeptNode {
  started?: number
  node?: ReactiveNode<object>
  /** Changes kept over a reload are taken once, by the first node */
  tookKeptEdits?: boolean
}

export class EntryLocaleAtoms {
  constructor(
    public readonly entry: EntryAtoms,
    public readonly requestedLocale: string | null
  ) {}

  /** Counts the times the edits started over from what is saved */
  #editsStarted = atom(0)
  // Made once in each store, the edit node keeps it there: a reload of the
  // entry does not depend on it, so it does not replace the node
  #editsKept = atom((): KeptNode => ({}))
  #startEditsOver = atom(null, (_get, set) => {
    set(this.#editsStarted, started => started + 1)
  })
  /** The file hash of the version the edits of a node started from */
  #bases = new WeakMap<ReactiveNode<object>, string>()
  /** Edits sent in a save that did not reach the remote, it can be retried */
  #sent = new WeakMap<ReactiveNode<object>, object>()
  /** One save at a time, the next starts from what the previous saved */
  #saves = pLimit(1)
  /** Edits not saved because both editors changed some fields */
  conflict = atom<EntryConflict>()
  /** Edits merged with a version saved meanwhile, then saved */
  mergeNotice = atom<string>()
  untranslated = atom(get => {
    const data = get(this.entry.data)
    return !data.entries.some(entry => entry.locale === this.requestedLocale)
  })
  #copyTranslationSource = atom(true)
  copyTranslationSource = atom(
    get => get(this.#copyTranslationSource),
    (_get, set, next: boolean) => {
      set(this.#copyTranslationSource, next)
      set(this.#startEditsOver)
    }
  )
  #selectedTranslationSourceLocale = atom<string>()
  translationSourceLocale = atom(
    get => {
      const data = get(this.entry.data)
      const locales = data.entries.flatMap(entry => {
        return entry.locale === null ? [] : [entry.locale]
      })
      const selected = get(this.#selectedTranslationSourceLocale)
      return selected && locales.includes(selected)
        ? selected
        : (locales[0] ?? null)
    },
    (get, set, next: string) => {
      set(this.#selectedTranslationSourceLocale, next)
      set(this.#startEditsOver)
    }
  )
  parentNeedsTranslation = atom(async get => {
    const data = get(this.entry.data)
    const translated = data.entries.some(
      entry => entry.locale === this.requestedLocale
    )
    if (translated || !this.requestedLocale || !data.parentId) return false
    const graph = get(graphAtom)
    const parent = await graph.first({
      select: Entry.id,
      id: data.parentId,
      locale: this.requestedLocale,
      status: 'preferDraft'
    })
    return !parent
  })
  selectedVersion = atom<SelectedVersion | null>(null)
  versions = atom(get => {
    const data = get(this.entry.data)
    const selectedLocale = data.entries.some(
      entry => entry.locale === this.requestedLocale
    )
      ? this.requestedLocale
      : get(this.translationSourceLocale)
    return new Map(
      data.entries
        .filter(entry => entry.locale === selectedLocale)
        .sort(
          (a, b) =>
            entryStatuses.indexOf(a.status) - entryStatuses.indexOf(b.status)
        )
        .map(entry => [entry.status, entry] as const)
    )
  })
  availableStatuses = atom(get => {
    return Array.from(get(this.versions).keys())
  })
  preferredEntry = atom(get => {
    const data = get(this.entry.data)
    const translated = data.entries.some(
      entry => entry.locale === this.requestedLocale
    )
    const sourceLocale = translated
      ? this.requestedLocale
      : get(this.translationSourceLocale)
    const entry =
      data.entries.find(
        entry => entry.locale === sourceLocale && entry.active
      ) ?? data.entries.find(entry => entry.locale === sourceLocale)
    assert(entry, `No readable entry for "${this.entry.id}"`)
    return entry
  })
  selectedEntry = atom(async (get): Promise<Entry> => {
    const data = get(this.entry.data)
    const preferredEntry = get(this.preferredEntry)
    const localeEntries = data.entries.filter(
      entry => entry.locale === preferredEntry.locale
    )
    const version = get(this.selectedVersion)
    if (!version) return preferredEntry
    if (version.type === 'status')
      return (
        localeEntries.find(entry => entry.status === version.status) ??
        preferredEntry
      )
    const client = get(clientAtom)
    const revision = await client.revisionData(version.file, version.ref)
    if (!revision) return preferredEntry
    const historyData = parseRecord(revision).data
    return {
      ...preferredEntry,
      title:
        typeof historyData.title === 'string'
          ? historyData.title
          : preferredEntry.title,
      path:
        typeof historyData.path === 'string'
          ? historyData.path
          : preferredEntry.path,
      data: historyData
    }
  })
  historyReady = atom(async get => {
    const versions = get(this.versions)
    const entry =
      Array.from(versions.values()).find(version => version.active) ??
      versions.values().next().value
    assert(entry, `No readable entry for "${this.entry.id}"`)
    const config = get(configAtom)
    const client = get(clientAtom)
    const file = join(Config.contentDir(config), entry.filePath)
    const revisions = await client.revisions(file)
    // The latest revision of the file the entry is in holds its current
    // content. The latest of all can be another version, such as a draft
    // that was discarded since.
    const current = revisions.findIndex(revision => revision.file === file)
    return revisions.filter((_, index) => index !== current)
  })
  historyState = atomWithPending(this.historyReady)

  /**
   * The node of the active version, which holds the edits. It is made once and
   * kept while another version is shown and over reloads of the entry, saving
   * rebases it, until the edits start over.
   */
  editNode = atom(async get => {
    const started = get(this.#editsStarted)
    const kept = get(this.#editsKept)
    if (kept.node && kept.started === started) return kept.node
    const entry = get(this.preferredEntry)
    const isUntranslated = get(this.untranslated)
    const policy = get(policyAtom)
    const readOnly =
      !isUntranslated && (!entry.active || !policy.canUpdate(entry))
    const node = await this.#node(get, entry, readOnly, !kept.tookKeptEdits)
    if (kept.node && kept.started === started) return kept.node
    if (!isUntranslated && !this.#bases.has(node))
      this.#bases.set(node, entry.fileHash)
    if (!node.readOnly)
      Object.assign(kept, {started, node, tookKeptEdits: true})
    return node
  })
  /** The node of the version that is shown */
  selectedNode = atom(async get => {
    const version = get(this.selectedVersion)
    const entry = await get(this.selectedEntry)
    if (!version || (version.type === 'status' && entry.active))
      return get(this.editNode)
    return this.#node(get, entry, true, false)
  })
  async #node(
    get: Getter,
    entry: Entry,
    readOnly: boolean,
    takeKeptEdits: boolean
  ) {
    const isUntranslated = get(this.untranslated)
    const config = get(configAtom)
    const type = config.schema[entry.type]
    assert(type, `Type "${entry.type}" not found in config`)
    // Starting a translation from scratch still keeps the shared fields, as
    // saving it writes them to every language
    let data =
      !isUntranslated || get(this.copyTranslationSource)
        ? entry.data
        : Type.sharedData(type, entry.data)
    // An old URL belongs to the language it was published in
    if (isUntranslated && data) data = dataWithoutAliases(data)
    if (isUntranslated && data && this.requestedLocale) {
      // Shared values are saved to every language, their links stay as they
      // are. Fields nested in an object localize their own links.
      const own = fromEntries(
        entries(data).filter(([key]) => {
          const field = Type.field(type, key)
          return !field || !Field.options(field).shared
        })
      )
      const linkIds = new Set(
        Type.references(type, own)
          .filter(reference => reference.linkType === 'entry')
          .map(reference => reference.targetId)
      )
      if (linkIds.size > 0) {
        const graph = get(graphAtom)
        const translated = await graph.find({
          select: Entry.id,
          id: {in: Array.from(linkIds)},
          locale: this.requestedLocale,
          status: 'preferDraft'
        })
        data = {
          ...data,
          ...Type.localizeLinks(type, own, {
            locale: this.requestedLocale,
            entryIds: new Set(translated)
          })
        }
      }
    }
    const value = Type.withInitialValue(
      type,
      {
        ...Type.initialValue(type),
        ...data,
        ...(isUntranslated ? {path: undefined} : undefined)
      },
      {fieldI18n: Config.fieldI18n(config, entry.workspace, entry.root)}
    )
    // Changes kept over a reload for an update apply to what is saved now
    const kept = takeKeptEdits ? get(keptEditsAtom) : undefined
    if (
      !kept ||
      kept.entryId !== this.entry.id ||
      kept.locale !== this.requestedLocale
    )
      return new ReactiveNode<object>(value, readOnly)
    const {checkpoint, edited} = kept
    // Saving them resolves the fields another editor changed as well
    if (
      !isUntranslated &&
      !readOnly &&
      conflicts(checkpoint, edited, value).length > 0
    ) {
      const node = new ReactiveNode<object>(checkpoint, readOnly, edited)
      this.#bases.set(node, supersededBase)
      return node
    }
    return new ReactiveNode<object>(
      value,
      readOnly,
      rebasedEdits(checkpoint, edited, value) as object | undefined
    )
  }
  /**
   * Brings the edits up to date with this language as it is saved now, eg.
   * after saving another language wrote its shared fields into this one.
   * Edits made since keep their changes. Where another editor changed the
   * same fields the edits stay as they are, saving them resolves these.
   */
  refreshEditing = atom(null, async (get, set) => {
    const editNode = await get(this.editNode)
    if (editNode.readOnly || get(this.untranslated)) return
    // The entry shows a change before it is committed, which can still fail
    if (this.#saves.activeCount > 0 || get(hasUncommittedAtom)) return
    const entry = get(this.preferredEntry)
    if (!entry.active) return
    const saved = this.#loaded(get, entry.data)
    const checkpoint = this.#checkpoint(get, editNode, saved)
    if (conflicts(checkpoint, get(editNode.value), saved).length > 0) return
    this.#bases.set(editNode, entry.fileHash)
    this.#sent.delete(editNode)
    if (!equal(checkpoint, saved)) set(editNode.rebase, {checkpoint, saved})
  })
  /**
   * The value the edits of a node started from. A retried save can land after
   * all, the edits made since then started from what it sent.
   */
  #checkpoint(get: Getter, node: ReactiveNode<object>, saved: object) {
    const checkpoint = get(node.checkpoint)
    const sent = this.#sent.get(node)
    const landed = sent && rebaseValue(checkpoint, sent, saved) === saved
    return landed ? sent : checkpoint
  }
  /** The saved data of this language as the editor loads it */
  #loaded(get: Getter, data: object): Record<string, unknown> {
    const {type, workspace, root} = get(this.entry.data)
    const config = get(configAtom)
    const typeConfig = config.schema[type]
    assert(typeConfig, `Type "${type}" not found in config`)
    return Type.withInitialValue(
      typeConfig,
      {...Type.initialValue(typeConfig), ...data},
      {fieldI18n: Config.fieldI18n(config, workspace, root)}
    )
  }
  richTextImages = atom(async get => {
    const entry = await get(this.selectedEntry)
    const config = get(configAtom)
    const type = config.schema[entry.type]
    assert(type, `Type "${entry.type}" not found in config`)
    const value = Type.withInitialValue(type, {
      ...Type.initialValue(type),
      ...entry.data
    })
    const imageIds = Array.from(
      new Set(
        Type.references(type, value)
          .filter(reference => reference.linkType === 'image')
          .map(reference => reference.targetId)
      )
    )
    if (imageIds.length === 0) return new Map<string, ResolvedEditorImage>()
    const graph = get(graphAtom)
    const images = await graph.find({
      id: {in: imageIds},
      preferredLocale: this.requestedLocale ?? entry.locale ?? undefined,
      status: 'preferDraft',
      select: {
        id: Entry.id,
        url: Entry.url,
        alt: FileData.alt,
        hash: FileData.hash
      }
    })
    const baseUrl =
      Config.baseUrl(config) ??
      (typeof location === 'undefined' ? undefined : location.href)
    return new Map(
      images.map(image => [
        image.id,
        {
          src: MediaLocation.versionedUrl(
            URL.parse(image.url, baseUrl)?.href ?? '',
            image.hash
          ),
          alt: mediaAltText(
            image.alt,
            this.requestedLocale ?? entry.locale ?? undefined
          )
        }
      ])
    )
  })
  anchors = atom(async get => {
    const entry = await get(this.selectedEntry)
    const node = await get(this.selectedNode)
    const type = get(configAtom).schema[entry.type]
    assert(type, `Type "${entry.type}" not found in config`)
    return Type.anchors(type, get(node.value) as Record<string, unknown>)
  })
  #previewUrlRetry = atom(0)
  retryPreviewUrl = atom(null, (get, set) => {
    retryPreviewToken(get(clientAtom))
    set(this.#previewUrlRetry, current => current + 1)
  })
  #value(get: Getter, node: ReactiveNode<object>) {
    const {type} = get(this.entry.data)
    const typeConfig = get(configAtom).schema[type]
    assert(typeConfig, `Type "${type}" not found in config`)
    return withPath(typeConfig, get(node.value) as Record<string, unknown>)
  }
  previewEntryReady = atom(async get => {
    const activeEntry = await get(this.selectedEntry)
    const node = await get(this.selectedNode)
    const value = this.#value(get, node)
    return {
      ...activeEntry,
      title: typeof value.title === 'string' ? value.title : activeEntry.title,
      path: typeof value.path === 'string' ? value.path : activeEntry.path,
      data: value
    }
  })
  previewEntry = unwrap(this.previewEntryReady, previous => previous)
  previewUrlReady = atom(async get => {
    get(this.#previewUrlRetry)
    const versions = get(this.versions)
    const targetUrl =
      Array.from(versions.values()).find(version => version.active)?.url ??
      versions.values().next().value?.url
    if (!targetUrl) return undefined
    try {
      const base = new URL(get(handlerUrlAtom))
      const previewToken = await getPreviewToken(get(clientAtom))
      if (!previewToken) return undefined
      base.searchParams.set('preview', previewToken)
      base.searchParams.set('returnTo', targetUrl)
      return base.toString()
    } catch {
      return undefined
    }
  })
  previewUrlState = atomWithPending(this.previewUrlReady)
  #shownNode = unwrap(this.selectedNode, previous => previous)
  previewPayloadSignal = atom(get => {
    const version = get(this.selectedVersion)
    const node = get(this.#shownNode)
    // The payload carries the content sha, so a sync or save that moves it
    // must resend the payload or the preview cookie keeps a stale hash.
    const sha = get(shaAtom)
    return [version, node ? get(node.value) : undefined, sha]
  })
  updatePreviewPayload = atom(null, async get => {
    const node = await get(this.selectedNode)
    const value = this.#value(get, node)
    const activeEntry = Array.from(get(this.versions).values()).find(
      version => version.active
    )
    if (!activeEntry) return undefined
    const contentHash = await get(shaAtom)
    if (!contentHash) return undefined
    const selected = get(this.selectedVersion)
    const status =
      selected?.type === 'status' ? selected.status : activeEntry.status
    const nextEntry = {
      ...activeEntry,
      title: typeof value.title === 'string' ? value.title : activeEntry.title,
      path: typeof value.path === 'string' ? value.path : activeEntry.path,
      data: value,
      status
    }
    const schema = get(configAtom).schema
    const decoder = new TextDecoder()
    const baseText = decoder.decode(
      JsonLoader.format(schema, createRecord(activeEntry, activeEntry.status))
    )
    const nextText = decoder.decode(
      JsonLoader.format(schema, createRecord(nextEntry, status))
    )
    return encodePreviewPayload({
      locale: activeEntry.locale,
      entryId: activeEntry.id,
      contentHash,
      status,
      patch: await createFilePatch(baseText, nextText)
    })
  })

  /**
   * Field validation errors of the edited values. Publishing is blocked while
   * there are any, drafts can be saved with errors.
   */
  errors = dispense((node: ReactiveNode<object>) =>
    atom((get): Array<FieldValidationError> => {
      if (node.readOnly) return []
      const data = get(this.entry.data)
      const config = get(configAtom)
      const type = config.schema[data.type]
      assert(type, `Type "${data.type}" not found in config`)
      return validateEntry(type, this.#value(get, node), {
        fieldI18n: Config.fieldI18n(config, data.workspace, data.root),
        fieldOptions: policyFieldOptions(config, get(policyAtom), {
          workspace: data.workspace,
          root: data.root,
          type: data.type,
          id: data.id,
          parents: data.parents.map(parent => parent.id),
          locale: this.requestedLocale
        })
      })
    })
  )

  /** Whether the edited values have validation errors */
  hasErrors = dispense((node: ReactiveNode<object>) =>
    atom(get => get(this.errors(node)).length > 0)
  )

  /**
   * Content saved apart from the edits, such as a restored revision, a removed
   * draft or a replaced file, becomes what the edits are made on. Changes that
   * are not saved yet stay on top of it.
   */
  #savedApart = atom(
    null,
    async (
      get,
      set,
      from: ReactiveNode<object> | undefined,
      saved?: SavedVersion
    ) => {
      const editNode = await get(this.editNode)
      if (from === editNode) return
      const content =
        saved ??
        (await get(graphAtom).first({
          select: {data: Entry.data, fileHash: Entry.fileHash},
          id: this.entry.id,
          locale: this.requestedLocale,
          status: 'preferDraft'
        }))
      if (!content) return
      const checkpoint = get(editNode.checkpoint)
      this.#bases.set(editNode, content.fileHash)
      set(editNode.rebase, {
        checkpoint,
        saved: this.#loaded(get, content.data)
      })
    }
  )

  saveDraft = atom(null, (get, set, node: ReactiveNode<object>) => {
    set(this.mergeNotice, undefined)
    return this.#saves(() => this.#save(get, set, node, 'draft'))
  })

  publishEdits = atom(null, (get, set, node: ReactiveNode<object>) => {
    set(this.mergeNotice, undefined)
    return this.#saves(() => this.#save(get, set, node, 'published'))
  })

  /** Save the merge with the field choices, or open a new conflict */
  resolveConflict = atom(
    null,
    async (get, set, choices: Record<string, MergeChoice>) => {
      const conflict = get(this.conflict)
      if (!conflict) return false
      const {node, loaded, theirs} = conflict
      // Includes what was typed until the dialog opened
      const mine = get(node.value) as Record<string, unknown>
      set(this.conflict, undefined)
      this.#bases.set(node, conflict.fileHash)
      const merged = rebaseValue(loaded, mine, theirs, [], [], choices)
      set(node.rebase, {checkpoint: loaded, saved: theirs})
      for (const {path} of conflict.merge.conflicts)
        set(node.field(path[0]), (merged as Record<string, unknown>)[path[0]])
      return this.#saves(() => this.#save(get, set, node, conflict.status))
    }
  )

  /** Drop the edits for the version saved meanwhile */
  discardConflict = atom(null, (get, set) => {
    const conflict = get(this.conflict)
    if (!conflict) return
    set(this.conflict, undefined)
    this.#bases.set(conflict.node, conflict.fileHash)
    set(conflict.node.commit, conflict.theirs)
  })

  /**
   * Save the edits over the version they started from. When another version
   * was saved meanwhile, its changes are merged in and saved when no field
   * was changed by both, otherwise the conflict is left to the editor.
   * Resolves whether the edits were saved.
   */
  async #save(
    get: Getter,
    set: Setter,
    node: ReactiveNode<object>,
    status: 'draft' | 'published'
  ): Promise<boolean> {
    const {id, type, parentId, workspace, root} = get(this.entry.data)
    const typeConfig = get(configAtom).schema[type]
    assert(typeConfig, `Type "${type}" not found in config`)
    get(policyAtom).assert(
      status === 'draft' ? Permission.Update : Permission.Publish,
      this.#activeEntry(get)
    )
    const graph = get(graphAtom)
    const locale = this.requestedLocale
    const {checkpoint, data} = prepareData(get, node, typeConfig)
    try {
      const saved = await graph.create({
        type: typeConfig,
        id,
        // Used when the entry was removed meanwhile
        parentId,
        workspace,
        root,
        locale,
        status,
        set: data,
        overwrite: true,
        user: get(userAtom),
        // Edits without a base started before this language was saved, a
        // restored revision replaces whatever is saved
        base:
          this.#bases.get(node) ?? (node.readOnly ? undefined : supersededBase),
        select: {data: Entry.data, fileHash: Entry.fileHash}
      })
      if (!node.readOnly) this.#bases.set(node, saved.fileHash)
      this.#sent.delete(node)
      set(node.rebase, {checkpoint, saved: saved.data})
      await set(this.#savedApart, node, saved)
      return true
    } catch (error) {
      // Kept to retry in the activity, the editor keeps the edits unsaved
      if (isPendingMutation(error)) {
        this.#sent.set(node, checkpoint)
        return false
      }
      if (!isEntryConflict(error)) throw error
    }
    const current = await graph.first({
      id,
      locale,
      status: 'preferDraft',
      select: {
        data: Entry.data,
        fileHash: Entry.fileHash,
        status: Entry.status,
        updatedAt: Entry.updatedAt,
        updatedBy: Entry.updatedBy
      }
    })
    assert(current, `Entry "${id}" not found`)
    // Compare with values as the editor loads them
    const theirs = this.#loaded(get, current.data)
    const loaded = this.#checkpoint(get, node, theirs) as Record<
      string,
      unknown
    >
    // Editing goes on during a save
    const mine = get(node.value) as Record<string, unknown>
    const changedByBoth = conflicts(loaded, mine, theirs)
    const name = current.updatedBy?.name || undefined
    if (changedByBoth.length === 0) {
      this.#bases.set(node, current.fileHash)
      set(node.rebase, {checkpoint: loaded, saved: theirs})
      const notice = name
        ? `Merged with changes ${name} saved meanwhile`
        : 'Merged with changes saved meanwhile'
      // Publishing would also publish a draft this editor has not seen
      if (status === 'published' && current.status === 'draft') {
        set(this.mergeNotice, `${notice}. Check them before you publish.`)
        return false
      }
      const saved = await this.#save(get, set, node, status)
      if (saved) set(this.mergeNotice, notice)
      return saved
    }
    const keys = Object.keys(theirs).filter(
      key => !equal(loaded[key], theirs[key])
    )
    const ids = linkedIds(typeConfig, keys, [loaded, mine, theirs])
    set(this.conflict, {
      node,
      status,
      loaded,
      mine,
      theirs,
      fileHash: current.fileHash,
      merge: entryMerge({
        type: typeConfig,
        loaded,
        mine,
        theirs,
        conflicts: changedByBoth,
        locale,
        links: await this.#links(get, ids),
        name,
        // Saved in seconds
        date: current.updatedAt ? current.updatedAt * 1000 : undefined
      })
    })
    return false
  }

  /** Titles and previews of the linked entries the user can read */
  async #links(get: Getter, ids: Array<string>) {
    const {schema} = get(configAtom)
    const versions = await linkedEntryVersions(get, ids, Permission.Read)
    return new Map(
      ids.flatMap(id => {
        const entry = pickLinkedEntry(versions.get(id), this.requestedLocale)
        if (!entry) return []
        return [[id, {...entry, type: schema[entry.type]}] as const]
      })
    )
  }

  saveTranslation = atom(null, async (get, set, node: ReactiveNode<object>) => {
    assert(
      this.requestedLocale,
      `Cannot translate entry "${this.entry.id}" without a locale`
    )
    const dataState = get(this.entry.data)
    const sourceEntry = await get(this.selectedEntry)
    const policy = get(policyAtom)
    policy.assert(Permission.Update, {
      ...sourceEntry,
      locale: this.requestedLocale
    })
    if (dataState.parentId) {
      const graph = get(graphAtom)
      const parent = await graph.first({
        select: Entry.id,
        id: dataState.parentId,
        locale: this.requestedLocale,
        status: 'preferDraft'
      })
      assert(parent, 'Parent entry must be translated first')
    }
    const config = get(configAtom)
    const type = config.schema[dataState.type]
    assert(type, `Type "${dataState.type}" not found in config`)
    const {checkpoint, data} = prepareData(get, node, type)
    const graph = get(graphAtom)
    const saved = await graph.create({
      type,
      id: this.entry.id,
      parentId: dataState.parentId,
      workspace: dataState.workspace,
      root: dataState.root,
      locale: this.requestedLocale,
      status: config.enableDrafts ? 'draft' : 'published',
      set: data,
      user: get(userAtom),
      select: {data: Entry.data, fileHash: Entry.fileHash}
    })
    // The editor stays open on the translation, later saves start from it
    this.#bases.set(node, saved.fileHash)
    set(node.rebase, {checkpoint, saved: saved.data})
    await set(this.#savedApart, node, saved)
  })

  #activeEntry(get: Getter) {
    const data = get(this.entry.data)
    const entry = data.entries.find(candidate => {
      return candidate.locale === this.requestedLocale && candidate.active
    })
    assert(entry, `No active entry for locale "${this.requestedLocale}"`)
    return entry
  }

  publishDraft = atom(null, async (get, set) => {
    const entry = this.#activeEntry(get)
    get(policyAtom).assert(Permission.Publish, entry)
    set(this.mergeNotice, undefined)
    try {
      await get(graphAtom).publish({
        id: this.entry.id,
        locale: this.requestedLocale,
        status: 'draft',
        base: entry.fileHash
      })
    } catch (error) {
      // Kept to retry in the activity
      if (isPendingMutation(error)) return
      if (!isEntryConflict(error)) throw error
      set(
        this.mergeNotice,
        'This page was changed meanwhile. Check the changes before you publish.'
      )
    }
  })
  discardDraft = atom(null, async (get, set) => {
    const entry = this.#activeEntry(get)
    get(policyAtom).assert(Permission.Update, entry)
    await get(graphAtom).discard({
      id: this.entry.id,
      locale: this.requestedLocale,
      status: 'draft'
    })
    await set(this.#savedApart, undefined)
  })
  unpublish = atom(null, async get => {
    const entry = this.#activeEntry(get)
    get(policyAtom).assert(Permission.Publish, entry)
    await get(graphAtom).unpublish({
      id: this.entry.id,
      locale: this.requestedLocale
    })
  })
  archive = atom(null, async get => {
    const entry = this.#activeEntry(get)
    get(policyAtom).assert(Permission.Archive, entry)
    await get(graphAtom).archive({
      id: this.entry.id,
      locale: this.requestedLocale
    })
  })
  publishArchived = atom(null, async get => {
    const entry = this.#activeEntry(get)
    get(policyAtom).assert(Permission.Publish, entry)
    await get(graphAtom).publish({
      id: this.entry.id,
      locale: this.requestedLocale,
      status: 'archived'
    })
  })
  /**
   * When the draft is published and the published version unpublished, none
   * with scheduling off
   */
  schedules = atom(get => {
    if (!get(configAtom).enableScheduling) return {}
    const versions = get(this.versions)
    const draft = versions.get('draft')
    const published = versions.get('published')
    return {
      publish: draft && EntrySchedule.read(draft.data, 'publish'),
      unpublish: published && EntrySchedule.read(published.data, 'unpublish')
    }
  })
  /**
   * Editors can share the site preview of the latest draft with a link,
   * entries without one have nothing to show
   */
  canShare = atom(async get => {
    if (get(this.entry.preview) !== true) return false
    if (!(await get(canShareEntriesAtom))) return false
    return get(policyAtom).get(this.#activeEntry(get)).update
  })
  #changedShare = atom<{share: EntryShare | undefined}>()
  /** The link that shares the latest draft, if it is shared */
  shareReady = atom(async get => {
    const changed = get(this.#changedShare)
    if (changed) return changed.share
    return get(clientAtom).getShare(this.entry.id, this.requestedLocale)
  })
  #share = unwrap(this.shareReady, previous => previous)
  /** The loaded link, set when the share dialog changes it */
  share = atom(
    get => get(this.#share),
    (_get, set, share: EntryShare | undefined) => {
      set(this.#changedShare, {share})
    }
  )
  /** The schedule the dialog sets, with how the scheduled task is doing */
  scheduling = atom<EntryScheduling | undefined>(undefined)
  /** Open the schedule dialog once the status of the task is known */
  openScheduling = atom(null, async (get, set, action: ScheduleAction) => {
    const status = await get(clientAtom)
      .scheduleStatus?.()
      .catch(() => undefined)
    set(this.scheduling, {action, status})
  })
  /** Set or clear (with null) when a version changes status on its own */
  schedule = atom(
    null,
    async (get, _set, action: ScheduleAction, at: Date | null) => {
      const entry = this.#activeEntry(get)
      get(policyAtom).assert(Permission.Publish, entry)
      await get(graphAtom).schedule({
        id: this.entry.id,
        locale: this.requestedLocale,
        action,
        at,
        user: get(userAtom)
      })
    }
  )
  replaceFile = atom(null, async (get, set, file: File) => {
    const entry = this.#activeEntry(get)
    const policy = get(policyAtom)
    policy.assert(Permission.Update, entry)
    policy.assert(Permission.Upload, entry)
    const replaced = await set(requestUploadsAtom, {
      files: [file],
      destination: {
        workspace: entry.workspace,
        root: entry.root,
        parentId: entry.parentId ?? undefined,
        parents: entry.parents
      },
      replaceId: this.entry.id
    })
    if (replaced.length > 0) await set(this.#savedApart, undefined)
  })
}

export interface EntryTranslation {
  locale: string
  status?: EntryStatus | 'unpublished'
}

export function entryTranslations(
  locales: ReadonlyArray<string>,
  entries: Array<Pick<Entry, 'locale' | 'status' | 'active' | 'main'>>
): Array<EntryTranslation> {
  return locales.map(locale => {
    const version = entries.find(
      entry => entry.locale === locale && entry.active
    )
    if (version?.status === 'draft' && version.main)
      return {locale, status: 'unpublished'}
    return {locale, status: version?.status}
  })
}

export class EntryAtoms {
  constructor(
    public readonly id: string,
    public readonly data: Atom<EntryData>
  ) {}

  // Should UI show overview or editor?
  #selectedView = atom<EntryDefaultView>()
  #previousVersionsRequested = atom<boolean>()
  // Local history is cheap to load, so expand it unless toggled explicitly
  previousVersionsOpen = atom(
    get => get(this.#previousVersionsRequested) ?? get(localAtom),
    (_get, set, open: boolean) => set(this.#previousVersionsRequested, open)
  )

  incomingReferencesReady = atom(get => get(incomingReferencesAtoms(this.id)))
  incomingReferences = unwrap(
    this.incomingReferencesReady,
    previous => previous
  )

  #settings = atom(get => {
    const data = get(this.data)
    const typeConfig = get(configAtom).schema[data.type]
    const config = get(configAtom)
    const workspace = config.workspaces[data.workspace]
    assert(workspace, `Workspace "${data.workspace}" not found in config`)
    const root = getWorkspace(workspace).roots[data.root]
    assert(root, `Root "${data.root}" not found in config`)
    assert(typeConfig, `Type "${data.type}" not found in config`)
    const defaultView =
      Type.defaultView(typeConfig) ?? (data.hasChildren ? 'overview' : 'edit')
    const rootData = getRoot(root)
    const workspaceData = getWorkspace(workspace)
    const preview =
      Type.preview(typeConfig) ??
      rootData.preview ??
      workspaceData.preview ??
      config.preview
    const locales = rootData.isMediaRoot ? [] : (rootData.i18n?.locales ?? [])
    return {
      defaultView,
      fieldI18n: Root.fieldI18n(rootData),
      locales,
      preview
    }
  })

  type = atom(get => get(this.data).type)
  parentId = atom(get => get(this.data).parentId)
  workspace = atom(get => get(this.data).workspace)
  root = atom(get => get(this.data).root)
  parentPaths = atom(get =>
    get(this.data)
      .parents.filter(parent => parent.main)
      .map(parent => parent.path)
  )
  hasChildren = atom(get => get(this.data).hasChildren)
  canPublishParents = atom(get =>
    get(this.data).parents.every(parent => parent.status === 'published')
  )
  parentUnpublished = atom(get =>
    get(this.data).parents.some(parent => parent.status === 'draft')
  )
  fieldI18n = atom(get => get(this.#settings).fieldI18n)
  /** The locales of the root of the entry, none outside an i18n root */
  rootLocales = atom(get => get(this.#settings).locales)
  preview = atom(get => get(this.#settings).preview)
  translationSourceLocales = atom(get => {
    const data = get(this.data)
    return Array.from(
      new Set(
        data.entries.flatMap(entry =>
          entry.locale === null ? [] : [entry.locale]
        )
      )
    )
  })
  translations = atom(get => {
    const {workspace, root, entries} = get(this.data)
    const policy = get(policyAtom)
    // Versions the user can not read are left out of the entries, so their
    // locales would look untranslated
    const locales = get(this.#settings).locales.filter(locale =>
      policy.canRead({workspace, root, locale})
    )
    return entryTranslations(locales, entries)
  })
  view = atom(
    get => get(this.#selectedView) ?? get(this.#settings).defaultView,
    (get, set, next: EntryDefaultView) => {
      set(this.#selectedView, next)
    }
  )

  locales = dispense(
    (locale: string | null) => new EntryLocaleAtoms(this, locale)
  )
}

const entryFamily = dispense((entryId: string, permission: Permission) => {
  const data = atom(async get => {
    get(entryRevisionAtom(entryId))
    const load = get(entryLoader(permission))
    const [result, error] = await load(entryId)
    if (error) {
      throw error
    }
    assert(result, `Entry "${entryId}" not found`)
    return result
  })
  // A mounted view keeps its last loaded entry if the entry is removed, the
  // page atom replaces the view once the next page is ready
  const current = atom(get =>
    get(data).catch(error => {
      if (error instanceof MissingEntryError)
        return new Promise<never>(() => {})
      throw error
    })
  )
  let entry: EntryAtoms | undefined
  return atom(async get => {
    const initial = await get(data)
    return (entry ??= new EntryAtoms(
      entryId,
      unwrap(current, previous => previous ?? initial) as Atom<EntryData>
    ))
  })
})

/** An entry with the versions the policy allows with the permission */
export function entryAtoms(
  entryId: string,
  permission = Permission.Read
): Atom<Promise<EntryAtoms>> {
  return entryFamily(entryId, permission)
}

/** The versions linking to an entry, that the user can read */
export const incomingReferencesAtoms = dispense((targetId: string) =>
  atom(get => {
    // Links are added and removed by other entries
    get(shaAtom)
    return loadIncomingReferences(get, targetId)
  })
)

/** The versions linking to the entries, that the user can read */
export async function loadIncomingReferences(
  get: Getter,
  targetId: string | Array<string>
): Promise<EntryReferences> {
  const graph = get(graphAtom)
  const policy = get(policyAtom)
  const result = await graph.referencesTo({
    targetId,
    status: 'preferDraft'
  })
  const sourceIds = Array.from(
    new Set(result.references.map(reference => reference.sourceId))
  )
  const sources =
    sourceIds.length === 0
      ? []
      : await graph.find({
          id: {in: sourceIds},
          status: 'preferDraft',
          select: {
            id: Entry.id,
            title: Entry.title,
            type: Entry.type,
            workspace: Entry.workspace,
            root: Entry.root,
            locale: Entry.locale,
            status: Entry.status,
            path: Entry.path,
            url: Entry.url,
            // Access can be limited to entries below a parent
            parents: Entry.parents
          }
        })
  const sourceByLocale = new Map(
    sources.map(source => [referenceSourceKey(source), source] as const)
  )
  const sourceById = new Map(sources.map(source => [source.id, source]))
  const references: Array<EntryReferenceWithSource> = []
  const hidden: Array<EntryReference> = []
  for (const reference of result.references) {
    const source =
      sourceByLocale.get(referenceKey(reference)) ??
      sourceById.get(reference.sourceId)
    if (!source) continue
    if (policy.canRead(source)) references.push({reference, source})
    else hidden.push(reference)
  }
  return {references, hidden, total: result.total}
}

function referenceKey(reference: {
  sourceId: string
  sourceLocale: string | null
}) {
  return `${reference.sourceId}\0${reference.sourceLocale ?? ''}`
}

function referenceSourceKey(source: EntryReferenceSource) {
  return `${source.id}\0${source.locale ?? ''}`
}

const entryLoader = dispense((permission: Permission) =>
  atom(get => {
    const config = get(configAtom)
    const graph = get(graphAtom)
    const policy = get(policyAtom)
    const visibleTypes = entries(config.schema)
      .filter(([, type]) => !Type.isHidden(type))
      .map(([name]) => name)
    return loader(async ids => {
      const rows = await graph.find({
        groupBy: Entry.id,
        select: selection,
        id: {in: ids},
        status: 'preferDraft'
      })
      // A relation takes the status of its query, so the versions that are
      // not active, such as the published one under a draft, are read apart
      const versions = await graph.find({
        select: Entry,
        id: {in: ids},
        status: 'all'
      })
      const parentIds = await graph.find({
        select: Entry.parentId,
        parentId: {in: ids},
        filter: {_type: {in: visibleTypes}},
        groupBy: Entry.parentId,
        status: 'preferDraft'
      })
      const byId = new Map(rows.map(row => [row.id, row] as const))
      return ids.map(id => {
        const row = byId.get(id)
        if (!row) return [null, new MissingEntryError(id)] as const
        const visible = versions.filter(
          entry => entry.id === id && policy.check(permission, entry)
        )
        if (visible.length === 0)
          return [null, new MissingEntryError(id)] as const
        return [
          {
            ...row,
            entries: visible,
            hasChildren: parentIds.includes(id)
          },
          null
        ] as const
      })
    })
  })
)

export class MissingEntryError extends Error {
  constructor(public id: string) {
    super(`Missing entry ${id}`)
    this.name = 'MissingEntryError'
  }
}

export interface TreeEntrySummary {
  id: string
  title: string
  type: string
  status: EntryStatus
  main: boolean
  locale: string | null
  parentId: string | null
  parents: Array<string>
  workspace: string
  root: string
  hasChildren: boolean
}

interface TreeEntryData {
  entries: Array<Omit<TreeEntrySummary, 'hasChildren'>>
  hasChildren: boolean
}

interface TreeChildrenLocation {
  workspace: string
  root: string
  parentId: string | null
}

const treeEntrySelect = {
  id: Entry.id,
  title: Entry.title,
  type: Entry.type,
  status: Entry.status,
  main: Entry.main,
  locale: Entry.locale,
  parentId: Entry.parentId,
  parents: Entry.parents,
  workspace: Entry.workspace,
  root: Entry.root
}

const treeChildSelect = {
  id: Entry.id,
  type: Entry.type,
  locale: Entry.locale,
  parentId: Entry.parentId,
  parents: Entry.parents,
  workspace: Entry.workspace,
  root: Entry.root
}

export function preferredTreeEntries<
  Item extends {id: string; locale: string | null}
>(items: Array<Item>, locale: string | null): Array<Item> {
  const translated = new Set(
    items.filter(item => item.locale === locale).map(item => item.id)
  )
  const untranslated = new Set<string>()
  return items.filter(item => {
    if (translated.has(item.id)) return item.locale === locale
    if (untranslated.has(item.id)) return false
    untranslated.add(item.id)
    return true
  })
}

export async function loadTreeChildren(
  get: Getter,
  location: TreeChildrenLocation,
  locale: string | null,
  permission: Permission,
  orderBy?: Order | Array<Order>
): Promise<Array<TreeEntryAtoms>> {
  const config = get(configAtom)
  const graph = get(graphAtom)
  const policy = get(policyAtom)
  const visibleTypes = entries(config.schema)
    .filter(([, type]) => !Type.isHidden(type))
    .map(([name]) => name)
  const matches = await graph.find({
    ...location,
    filter: {_type: {in: visibleTypes}},
    orderBy,
    select: treeChildSelect,
    status: 'preferDraft'
  })
  return preferredTreeEntries(
    matches.filter(entry => policy.check(permission, entry)),
    locale
  ).map(entry => treeEntryAtoms(entry.id, permission))
}

const treeEntryLoader = dispense((permission: Permission) =>
  atom(get => {
    const config = get(configAtom)
    const graph = get(graphAtom)
    const policy = get(policyAtom)
    const visibleTypes = entries(config.schema)
      .filter(([, type]) => !Type.isHidden(type))
      .map(([name]) => name)
    return loader<TreeEntryData>(async ids => {
      const [rows, children] = await Promise.all([
        graph.find({
          id: {in: ids},
          select: treeEntrySelect,
          status: 'preferDraft'
        }),
        graph.find({
          filter: {_type: {in: visibleTypes}},
          parentId: {in: ids},
          select: treeChildSelect,
          status: 'preferDraft'
        })
      ])
      const entriesById = new Map<string, Array<(typeof rows)[number]>>()
      for (const entry of rows) {
        const versions = entriesById.get(entry.id) ?? []
        versions.push(entry)
        entriesById.set(entry.id, versions)
      }
      const parentsWithChildren = new Set(
        children
          .filter(child => policy.check(permission, child))
          .flatMap(child => (child.parentId ? [child.parentId] : []))
      )
      return ids.map(id => {
        const entryVersions = entriesById.get(id)
        if (!entryVersions) return [null, new MissingEntryError(id)] as const
        return [
          {
            entries: entryVersions,
            hasChildren: parentsWithChildren.has(id)
          },
          null
        ] as const
      })
    })
  })
)

export class TreeEntryAtoms {
  #data = atom(async get => {
    get(entryRevisionAtom(this.id))
    const [data, error] = await get(treeEntryLoader(this.permission))(this.id)
    if (error) throw error
    assert(data, `Tree entry "${this.id}" not found`)
    return data
  })

  constructor(
    public readonly id: string,
    public readonly permission: Permission
  ) {}

  ready = atom(async get => {
    await get(this.#data)
    return this
  })

  raw = dispense((locale: string | null) =>
    atom(async get => {
      const data = await get(this.#data)
      const entry = preferredTreeEntries(data.entries, locale)[0]
      assert(entry, `Tree entry "${this.id}" has no versions`)
      return entry
    })
  )

  summary = dispense((locale: string | null) =>
    atom(async get => {
      const data = await get(this.#data)
      const config = get(configAtom)
      const policy = get(policyAtom)
      const entry = preferredTreeEntries(
        data.entries.filter(candidate => {
          const type = config.schema[candidate.type]
          return Boolean(
            type &&
            !Type.isHidden(type) &&
            policy.check(this.permission, candidate)
          )
        }),
        locale
      )[0]
      if (!entry) throw new MissingEntryError(this.id)
      return {...entry, hasChildren: data.hasChildren}
    })
  )

  parents = atom(async get => {
    const entry = await get(this.raw(null))
    const models = entry.parents.map(id => treeEntryAtoms(id, this.permission))
    await Promise.all(models.map(model => get(model.ready)))
    return models
  })

  children = dispense((locale: string | null) =>
    atom(async get => {
      get(shaAtom)
      const entry = await get(this.raw(locale))
      const type = get(configAtom).schema[entry.type]
      assert(type, `Type "${entry.type}" not found in config`)
      return loadTreeChildren(
        get,
        {
          workspace: entry.workspace,
          root: entry.root,
          parentId: this.id
        },
        locale,
        this.permission,
        Type.childrenOrder(type)
      )
    })
  )
}

const treeEntryFamily = dispense(
  (id: string, permission: Permission) => new TreeEntryAtoms(id, permission)
)

/**
 * An entry of a tree that lists what the policy allows with the permission.
 * Pickers list what can be explored, the sidebar what can be read.
 */
export function treeEntryAtoms(
  id: string,
  permission = Permission.Read
): TreeEntryAtoms {
  return treeEntryFamily(id, permission)
}
