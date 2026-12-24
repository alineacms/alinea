import {Config} from '#/core/Config.js'
import {Entry, type EntryStatus, entryStatuses} from '#/core/Entry.js'
import {createRecord} from '#/core/EntryRecord.js'
import {EntrySchedule, type ScheduleAction} from '#/core/EntrySchedule.js'
import type {QuerySettings} from '#/core/Graph.js'
import type {Field} from '#/core/Field.js'
import {getRoot, getType, hasType} from '#/core/Internal.js'
import {MediaLocation} from '#/core/media/MediaLocation.js'
import {isFileType} from '#/core/media/MediaTypes.js'
import {Permission, type Policy, type Resource} from '#/core/Role.js'
import {Type} from '#/core/Type.js'
import type {ChangesBatch} from '#/core/source/Change.js'
import {OverlaySource} from '#/core/source/OverlaySource.js'
import {bundleContents, SourceTransaction} from '#/core/source/Source.js'
import type {ReadonlyTree} from '#/core/source/Tree.js'
import {assert} from '#/core/util/Assert.js'
import {
  entryUrl,
  entryVersionFile,
  pathSuffix
} from '#/core/util/EntryFilenames.js'
import {
  generateKeyBetween,
  generateNKeysBetween
} from '#/core/util/FractionalIndexing.js'
import {entries, fromEntries, isRecord, keys} from '#/core/util/Objects.js'
import * as paths from '#/core/util/Paths.js'
import {slugify} from '#/core/util/Slugs.js'
import {unreachable} from '#/core/util/Types.js'
import {
  type CommitChange,
  type CommitRequest,
  commitChanges
} from '#/core/db/CommitRequest.js'
import type {
  ArchiveMutation,
  CreateMutation,
  MoveMutation,
  Mutation,
  PublishMutation,
  RemoveFileMutation,
  RemoveMutation,
  ScheduleMutation,
  UnpublishMutation,
  UpdateMutation,
  UploadFileMutation
} from '#/core/db/Mutation.js'
import {EntryConflictError} from '#/core/db/EntryConflictError.js'
import {aliasUrlsFromData} from '#/core/db/EntryAliases.js'
import {
  EntryUrlConflictError,
  type EntryUrlConflictErrorInfo
} from '#/core/db/EntryUrlConflictError.js'
import type {EntryDatabase} from './EntryDatabase.js'
import {dataWithUrlAlias, withoutRedirect} from './EntryUrlAliases.js'

type Op<T> = Omit<T, 'op'>

/**
 * A queried entry version. Compare `IndexedEntry` in entry/EntryTable.ts:
 * nothing here selects the extra columns it adds.
 */
type TransactionEntry = Entry & Required<Pick<Entry, 'versionStatus'>>

interface UrlCandidate extends Pick<
  Entry,
  'id' | 'type' | 'path' | 'parentId' | 'workspace' | 'root' | 'locale' | 'data'
> {
  parentPaths?: Array<string>
  url?: string
}

/** Where an entry version lives in the tree. */
interface EntryLocation {
  parentId: string | null
  workspace: string
  root: string
  locale?: string | null
}

interface MoveTarget extends EntryLocation {
  id: string
}

interface MoveUrlAliasUpdate {
  entry: TransactionEntry
  data: Record<string, unknown>
  /** Undefined for the moved entry itself, which is written by `move`. */
  filePath: string | undefined
}

// Excludes the exprs of stored data, which are not entry columns
const {
  aliases,
  createdAt,
  createdBy,
  updatedAt,
  updatedBy,
  publishAt,
  unpublishAt,
  ...EntrySelection
} = Entry

/**
 * What placing an entry among its siblings reads: their order and paths, plus
 * the fields a policy checks to reorder them. Skips parsing each sibling's data.
 */
const SiblingSelection = {
  id: Entry.id,
  index: Entry.index,
  path: Entry.path,
  main: Entry.main,
  type: Entry.type,
  workspace: Entry.workspace,
  root: Entry.root,
  parents: Entry.parents,
  locale: Entry.locale
}

interface Sibling extends Pick<
  Entry,
  | 'id'
  | 'index'
  | 'path'
  | 'main'
  | 'type'
  | 'workspace'
  | 'root'
  | 'parents'
  | 'locale'
> {}

/** Every version placed directly at a location. */
function siblingsOf({parentId, workspace, root, locale}: EntryLocation) {
  return {status: 'all', parentId, workspace, root, locale} as const
}

/**
 * Plans mutations inside the receiver's write transaction. Each mutation is
 * flushed so subsequent mutations query its result without retaining an
 * in-memory entry index. SQLite rolls the full batch back on failure.
 */
/** Fields of a media file an upload sets */
const mediaFileFields = new Set([
  'location',
  'previewUrl',
  'extension',
  'size',
  'hash',
  'sourceHash',
  'width',
  'height',
  'preview',
  'averageColor',
  'thumbHash'
])

/** Fields of a media file editors fill in, kept when its file is replaced */
const mediaEditedFields = new Set(['alt', 'focus', 'metadata'])

/** Who created and last updated an entry and when, stamped in its metadata
 * field by the save hooks (see Entry.createdAt) */
const auditKeys = new Set(['createdAt', 'createdBy', 'updatedAt', 'updatedBy'])

/**
 * Whether an update of the metadata field only stamps its audit details,
 * which the system maintains outside field permissions. Any other change,
 * such as to its aliases, is permission checked.
 */
function onlyStampsAudit(before: unknown, after: unknown): boolean {
  if (before === undefined || before === null) before = {}
  if (!isRecord(before) || !isRecord(after)) return false
  const rest = (value: Record<string, unknown>) =>
    JSON.stringify(entries(value).filter(([key]) => !auditKeys.has(key)))
  return rest(before) === rest(after)
}

// Fields inside object fields can have their own rules, so each change in
// there is checked on its own path
function changedPaths(
  path: string,
  field: Field | undefined,
  before: unknown,
  after: unknown
): Array<string> {
  if (!field || !hasType(field)) return [path]
  const previous = Type.withInitialValue(field, isRecord(before) ? before : {})
  const next = Type.withInitialValue(field, isRecord(after) ? after : {})
  const fields = getType(field).allFields
  const result = [...new Set([...keys(previous), ...keys(next)])]
    .filter(key => JSON.stringify(previous[key]) !== JSON.stringify(next[key]))
    .flatMap(key =>
      changedPaths(`${path}.${key}`, fields[key], previous[key], next[key])
    )
  return result.length > 0 ? result : [path]
}

export class EntryTransaction implements AsyncDisposable {
  #workingDatabase: EntryDatabase
  #workingSource: OverlaySource
  #fromTree: ReadonlyTree
  #workingTree: ReadonlyTree
  #sourceTransaction: SourceTransaction
  #policy: Policy
  #messages = Array<string>()
  #fileChanges = Array<CommitChange>()
  #changedEntryIds = new Set<string>()
  #closed = false

  /** @internal Constructed by EntryDatabase.apply. */
  constructor(
    workingDatabase: EntryDatabase,
    workingSource: OverlaySource,
    sourceTransaction: SourceTransaction,
    from: ReadonlyTree,
    policy: Policy
  ) {
    this.#workingDatabase = workingDatabase
    this.#workingSource = workingSource
    this.#fromTree = from
    this.#workingTree = from
    this.#sourceTransaction = sourceTransaction
    this.#policy = policy
  }

  get changedEntryIds(): Array<string> {
    return Array.from(this.#changedEntryIds).sort()
  }

  async apply(mutations: ReadonlyArray<Mutation>): Promise<void> {
    this.#assertOpen()
    for (const mutation of mutations) {
      switch (mutation.op) {
        case 'create':
          await this.create(mutation)
          break
        case 'update':
          await this.update(mutation)
          break
        case 'publish':
          await this.publish(mutation)
          break
        case 'unpublish':
          await this.unpublish(mutation)
          break
        case 'archive':
          await this.archive(mutation)
          break
        case 'schedule':
          await this.schedule(mutation)
          break
        case 'move':
          await this.move(mutation)
          break
        case 'remove':
          await this.remove(mutation)
          break
        case 'removeFile':
          this.removeFile(mutation)
          break
        case 'uploadFile':
          this.uploadFile(mutation)
          break
        default:
          unreachable(mutation)
      }
      await this.#flush()
    }
  }

  async create({
    locale,
    type,
    data,
    root,
    workspace,
    fromSeed,
    parentId = null,
    id,
    insertOrder = 'last',
    status = 'published',
    overwrite = false,
    base
  }: Op<CreateMutation>): Promise<void> {
    assert(id, 'Create mutation is missing an id')
    const config = this.#workingDatabase.config
    const existing = await this.#versions(id)
    this.#assertBase(existing, locale, base)
    const existingMain = existing.find(
      entry => entry.locale === locale && entry.main
    )
    if (existingMain) {
      parentId = existingMain.parentId
      if (base) {
        // The entry can have moved since the edit started
        workspace = existingMain.workspace
        root = existingMain.root
      }
      workspace ??= existingMain.workspace
      root ??= existingMain.root
      assert(
        existingMain.workspace === workspace,
        `Cannot create entry with id ${id} in workspace ${workspace}, already exists in ${existingMain.workspace}`
      )
      assert(
        existingMain.root === root,
        `Cannot create entry with id ${id} in root ${root}, already exists in ${existingMain.root}`
      )
    }
    // A child lives in the workspace and root of its parent
    const parentEntry = parentId
      ? await this.#firstEntry({id: parentId, main: true})
      : undefined
    if (parentId) {
      assert(parentEntry, `Parent not found: ${parentId}`)
      workspace ??= parentEntry.workspace
      root ??= parentEntry.root
      assert(
        parentEntry.workspace === workspace && parentEntry.root === root,
        `Cannot create entry in ${workspace}/${root}, its parent ${parentId} lives in ${parentEntry.workspace}/${parentEntry.root}`
      )
    }
    // A new translation lives in the same workspace and root as the entry's
    // other locales
    const sibling = existing[0]
    if (sibling) {
      workspace ??= sibling.workspace
      root ??= sibling.root
    }
    workspace ??= keys(config.workspaces)[0]
    assert(
      workspace in config.workspaces,
      `Workspace "${workspace}" not found in config`
    )
    root ??= keys(config.workspaces[workspace])[0]
    assert(
      root in config.workspaces[workspace],
      `Root "${root}" not found in workspace "${workspace}"`
    )
    const rootConfig = config.workspaces[workspace][root]
    assert(rootConfig, 'Invalid root')
    const resource = {
      workspace,
      root,
      type,
      id,
      locale,
      parents: parentEntry ? [...parentEntry.parents, parentEntry.id] : []
    }
    this.#policy.assert(Permission.Create, resource)
    // Media has no drafts: uploading it is what publishes it
    const media = this.#isFile(type) || type === 'MediaLibrary'
    if (status === 'published')
      this.#policy.assert(
        media ? Permission.Upload : Permission.Publish,
        resource
      )
    const i18n = getRoot(rootConfig).i18n
    if (i18n) assert(i18n.locales.includes(locale as string), 'Invalid locale')
    else assert(locale === null, 'Invalid locale')

    let parent: TransactionEntry | undefined
    if (parentId) {
      parent = await this.#firstEntry({id: parentId, locale, main: true})
      assert(parent, `Parent not found: ${parentId}`)
      this.#policy.assert(Permission.Create, parent)
    }
    assert(typeof data === 'object', 'Invalid data')
    data = EntrySchedule.strip(data)
    const title = data.title ?? data.path
    assert(typeof title === 'string', 'Missing title')
    let path = slugify(typeof data.path === 'string' ? data.path : title)
    assert(path.length > 0, 'Invalid path')
    const existingPath = existingMain?.path
    if (existingPath !== path)
      path = await this.#availablePath(path, {
        id,
        parentId,
        root,
        workspace,
        locale
      })
    if (status !== 'published' && existingPath) path = existingPath

    if (overwrite && existingMain && this.#isFile(existingMain.type)) {
      const stored = existingMain.data
      // Only a replace uploads the new file in this same commit
      const replacesFile =
        typeof data.location === 'string' &&
        this.#uploadedFile(
          MediaLocation.storagePath(config, workspace, data.location)
        )
      if (replacesFile) {
        if (
          typeof stored.location === 'string' &&
          stored.location !== data.location
        )
          this.removeFile({
            location: MediaLocation.storagePath(
              config,
              existingMain.workspace,
              stored.location
            )
          })
        const edited = entries(stored).filter(
          ([key]) => mediaEditedFields.has(key) && data[key] === undefined
        )
        data = {...data, ...fromEntries(edited)}
        // Who replaced the file goes over the stored details
        if (isRecord(stored.metadata) && isRecord(data.metadata))
          data.metadata = {...stored.metadata, ...data.metadata}
      } else {
        // Other saves keep the current file, whatever file the editor showed
        // (eg. one from before a replace)
        const other = entries(data).filter(([key]) => !mediaFileFields.has(key))
        const file = entries(stored).filter(([key]) => mediaFileFields.has(key))
        data = {...fromEntries(other), ...fromEntries(file)}
      }
    }
    assert(
      overwrite ||
        !existing.some(
          entry => entry.locale === locale && entry.versionStatus === status
        ),
      `Cannot create duplicate entry with id ${id}`
    )
    let index = existingMain?.index ?? existing.at(0)?.index
    if (!index) {
      const location = {parentId, workspace, root, locale}
      const previous =
        insertOrder === 'first'
          ? null
          : await this.#siblingIndex(location, 'desc')
      const next =
        insertOrder === 'last'
          ? null
          : await this.#siblingIndex(location, 'asc')
      index = generateKeyBetween(previous, next)
    }
    const parentDir = await this.#parentDir(
      parentId,
      locale,
      workspace,
      root,
      parent
    )
    const filePath = paths.join(parentDir, entryVersionFile(path, status))
    if (locale !== null && status === 'published') {
      const from = existing.find(
        entry => entry.locale !== locale && entry.versionStatus === 'published'
      )
      if (from) {
        const typeInstance = config.schema[type]
        assert(typeInstance, `Type not found: ${type}`)
        // Fill in shared fields missing from data without moving its keys
        const shared = Type.sharedData(typeInstance, from.data, data) ?? {}
        data = withMissing(data, shared)
      }
    }
    // Saving over a version of this locale updates its fields
    const current = existing.find(
      entry => entry.locale === locale && entry.active
    )
    if (current) this.#assertUpdate(current, {path, ...data})
    if (status === 'published')
      data = await this.#publishedData(
        {id, type, path, parentId, workspace, root, locale, data},
        await this.#firstEntry({
          id,
          locale,
          versionStatus: {in: ['published']}
        })
      )
    // Saving over a version keeps its schedule
    data = keepSchedule(
      data,
      status,
      existing.find(
        entry => entry.locale === locale && entry.versionStatus === status
      )
    )
    const record = createRecord(
      {
        id,
        type,
        index,
        path,
        seeded: fromSeed ?? existingMain?.seeded ?? null,
        data,
        title
      },
      status
    )
    if (fromSeed && data.title === undefined) delete record.title
    if (status === 'published') {
      // Publishing replaces the versions of this locale, its children move
      // along to a new path
      for (const version of existing.filter(entry => entry.locale === locale))
        this.#sourceTransaction.remove(version.filePath)
      if (existingMain && existingMain.path !== path)
        this.#sourceTransaction.rename(
          existingMain.childrenDir,
          paths.join(existingMain.parentDir, path)
        )
    }
    this.#addRecord(filePath, record)
    this.#messages.push(this.#report(current ? 'update' : 'create', title))
  }

  async update({
    id,
    locale,
    status,
    set,
    base
  }: Op<UpdateMutation>): Promise<void> {
    assert(id, 'Update mutation is missing an id')
    if (base) this.#assertBase(await this.#versions(id, locale), locale, base)
    const entry = await this.#firstEntry({
      id,
      locale,
      versionStatus: {in: [status]}
    })
    assert(entry, `Entry not found: ${id}`)
    const updates = EntrySchedule.strip(
      fromEntries(entries(set).map(([key, value]) => [key, value ?? null]))
    )
    let data = {...entry.data, ...updates}
    this.#assertUpdate(entry, data)
    const desiredPath = slugify(
      (data.path as string) ?? entry.data.path ?? entry.path
    )
    const lockPath = entry.versionStatus !== 'published' && !entry.main
    const path = lockPath
      ? entry.path
      : await this.#availablePath(desiredPath, {
          id,
          parentId: entry.parentId,
          root: entry.root,
          workspace: entry.workspace,
          locale
        })
    const childrenDir = paths.join(entry.parentDir, path)
    const filePath = entryVersionFile(childrenDir, entry.versionStatus)
    if (entry.versionStatus === 'published') {
      this.#policy.assert(Permission.Publish, entry)
      if (filePath !== entry.filePath) await this.#rename(id, locale, path)
      data = await this.#publishedData(
        {
          id,
          type: entry.type,
          path,
          parentId: entry.parentId,
          root: entry.root,
          workspace: entry.workspace,
          locale,
          data
        },
        entry
      )
    }
    const record = createRecord(
      {
        id,
        type: entry.type,
        index: entry.index,
        path,
        seeded: entry.seeded,
        data
      },
      entry.versionStatus
    )
    if (entry.versionStatus !== 'published' && path !== entry.path)
      record.path = path
    this.#addRecord(filePath, record)
    this.#messages.push(this.#report('update', entry.title))
  }

  async publish({
    id,
    locale,
    status,
    base,
    scheduled
  }: Op<PublishMutation>): Promise<void> {
    assert(id, 'Publish mutation is missing an id')
    const versions = await this.#versions(id, locale)
    this.#assertBase(versions, locale, base)
    const entry = withStatus(versions, status)
    // A schedule cancelled, moved or carried out since it was found due is
    // left alone, rather than published anyway
    if (scheduled && !isDue(entry, 'publish')) return
    assert(entry, `Entry not found: ${id}`)
    this.#policy.assert(Permission.Publish, entry)
    const path = await this.#availablePath(
      slugify((entry.data.path as string) ?? entry.path),
      {
        id,
        parentId: entry.parentId,
        root: entry.root,
        workspace: entry.workspace,
        locale
      }
    )
    const childrenDir = paths.join(entry.parentDir, path)
    const published = withStatus(versions, 'published')
    const data = await this.#publishedData(
      {
        id,
        type: entry.type,
        path,
        parentId: entry.parentId,
        root: entry.root,
        workspace: entry.workspace,
        locale,
        data: entry.data
      },
      published
    )
    for (const version of versions)
      this.#sourceTransaction.remove(version.filePath)
    if (entry.path !== path)
      this.#sourceTransaction.rename(entry.childrenDir, childrenDir)
    this.#addRecord(
      `${childrenDir}.json`,
      createRecord(
        {...entry, path, data: keepSchedule(data, 'published', published)},
        'published'
      )
    )
    this.#messages.push(
      this.#report(scheduled ? 'scheduled publish' : 'publish', entry.title)
    )
  }

  async unpublish({
    id,
    locale,
    scheduled
  }: Op<UnpublishMutation>): Promise<void> {
    assert(id, 'Unpublish mutation is missing an id')
    if (scheduled) {
      const versions = await this.#versions(id, locale)
      const published = withStatus(versions, 'published')
      if (!published || !isDue(published, 'unpublish')) return
      const draft = withStatus(versions, 'draft')
      // Nobody is there to see a draft go when it happens on schedule: keep
      // it, without a publish that would undo the unpublish
      if (draft) {
        this.#policy.assert(Permission.Publish, published)
        for (const version of versions)
          if (version !== draft)
            this.#sourceTransaction.remove(version.filePath)
        const data = EntrySchedule.strip(draft.data)
        if (data !== draft.data)
          this.#addRecord(
            draft.filePath,
            createRecord({...draft, data}, 'draft')
          )
        this.#messages.push(this.#report('scheduled unpublish', draft.title))
        return
      }
    }
    await this.#changeMainStatus(
      id,
      locale,
      'draft',
      Permission.Publish,
      scheduled
    )
  }

  /**
   * Set or clear when the draft is published or the published version is
   * unpublished. Publishing must come before unpublishing.
   */
  async schedule({
    id,
    locale,
    action,
    at,
    by,
    error
  }: Op<ScheduleMutation>): Promise<void> {
    assert(id, 'Schedule mutation is missing an id')
    const versions = await this.#versions(id, locale)
    const entry = withStatus(versions, EntrySchedule.versionStatus[action])
    const key = EntrySchedule.keys[action]
    if (error !== undefined) {
      // Record why carrying out the schedule failed, on the schedule itself
      // so editors see it. Left alone when the schedule changed meanwhile or
      // already shows this error.
      const current = entry && EntrySchedule.read(entry.data, action)
      if (!entry || !current || current.at !== at || current.error === error)
        return
      const data = {...entry.data, [key]: {...current, error}}
      this.#addRecord(
        entry.filePath,
        createRecord({...entry, data}, entry.versionStatus)
      )
      this.#messages.push(
        this.#report(`scheduled ${action} failed`, entry.title)
      )
      return
    }
    // Clearing stays possible with scheduling off, so a schedule left behind
    // does not run as soon as it is turned on again
    assert(
      at === null || this.#workingDatabase.config.enableScheduling,
      'Scheduled publishing is not enabled, see Config.enableScheduling'
    )
    assert(
      entry,
      action === 'publish'
        ? `Entry has no draft to publish: ${id}`
        : `Entry is not published: ${id}`
    )
    this.#policy.assert(Permission.Publish, entry)
    const {[key]: _, ...data} = entry.data
    if (at !== null) {
      const time = Date.parse(at)
      assert(!Number.isNaN(time), `Invalid schedule time: ${at}`)
      assert(time > Date.now(), 'A schedule must be in the future')
      const otherAction = action === 'publish' ? 'unpublish' : 'publish'
      const other = withStatus(
        versions,
        EntrySchedule.versionStatus[otherAction]
      )
      const otherSchedule = other && EntrySchedule.read(other.data, otherAction)
      if (otherSchedule) {
        const otherTime = Date.parse(otherSchedule.at)
        assert(
          action === 'publish' ? time < otherTime : time > otherTime,
          action === 'publish'
            ? 'Publishing must be scheduled before unpublishing'
            : 'Unpublishing must be scheduled after publishing'
        )
      }
      const iso = new Date(time).toISOString()
      data[key] = by
        ? {at: iso, by: {name: by.name, email: by.email}}
        : {at: iso}
    }
    this.#addRecord(
      entry.filePath,
      createRecord({...entry, data}, entry.versionStatus)
    )
    this.#messages.push(
      this.#report(at === null ? 'unschedule' : 'schedule', entry.title)
    )
  }

  async archive({id, locale}: Op<ArchiveMutation>): Promise<void> {
    assert(id, 'Archive mutation is missing an id')
    await this.#changeMainStatus(id, locale, 'archived', Permission.Archive)
  }

  async #changeMainStatus(
    id: string,
    locale: string | null,
    status: 'draft' | 'archived',
    permission: Permission,
    scheduled = false
  ): Promise<void> {
    const versions = await this.#versions(id, locale)
    const main = versions.find(entry => entry.main)
    assert(main, `Entry not found: ${id}`)
    this.#policy.assert(permission, main)
    for (const version of versions) {
      if (version !== main) this.#sourceTransaction.remove(version.filePath)
    }
    const filePath = entryVersionFile(main.childrenDir, status)
    // A schedule belongs to the status it was set on
    const data = EntrySchedule.strip(main.data)
    if (data === main.data) {
      this.#sourceTransaction.rename(main.filePath, filePath)
    } else {
      this.#sourceTransaction.remove(main.filePath)
      this.#addRecord(filePath, createRecord({...main, data}, status))
    }
    const op = status === 'draft' ? 'unpublish' : 'archive'
    this.#messages.push(
      this.#report(scheduled ? `scheduled ${op}` : op, main.title)
    )
  }

  async move({
    id,
    target,
    dropPosition,
    targetType = 'entry'
  }: Op<MoveMutation>): Promise<void> {
    assert(id, 'Move mutation is missing an id')
    const moving = await this.#versions(id)
    assert(moving.length, `Entry not found: ${id}`)
    let parentId: string | null
    let root: string
    let workspace: string
    if (targetType === 'root') {
      parentId = null
      root = target
      workspace = moving[0].workspace
    } else {
      const targetEntry = await this.#firstEntry({id: target, main: true})
      assert(targetEntry, `Target not found: ${target}`)
      parentId = dropPosition === 'on' ? target : targetEntry.parentId
      root = targetEntry.root
      workspace = targetEntry.workspace
    }
    assert(
      targetType === 'entry' || dropPosition === 'on',
      `Cannot move ${dropPosition} root ${target}`
    )
    const {config} = this.#workingDatabase
    const rootConfig = config.workspaces[workspace]?.[root]
    assert(rootConfig, `Root not found: ${root}`)
    assert(
      workspace === moving[0].workspace,
      'Cannot move entry to another workspace'
    )
    const action =
      parentId !== moving[0].parentId || root !== moving[0].root
        ? Permission.Move
        : Permission.Reorder
    for (const entry of moving) this.#policy.assert(action, entry)
    if (action === Permission.Move && parentId === null) {
      this.#policy.assert(Permission.Move, {workspace, root})
      const type = config.schema[moving[0].type]
      assert(
        type && Config.rootContains(config, rootConfig, type),
        `Root ${root} does not allow entries of type ${moving[0].type}`
      )
    }
    const moveTarget = {id, parentId, workspace, root}
    const aliasUpdates =
      action === Permission.Move
        ? await this.#moveUrlAliasUpdates(moveTarget, moving)
        : []
    const aliasDataByFilePath = new Map(
      aliasUpdates.map(update => [update.entry.filePath, update.data])
    )
    const siblings = (await this.#siblings({parentId, workspace, root})).filter(
      entry => entry.id !== id && entry.main
    )
    let insertion = siblings.length
    if (targetType !== 'root') {
      const targetIndex = siblings.findIndex(entry => entry.id === target)
      if (dropPosition === 'before') {
        assert(targetIndex >= 0, `Sibling not found: ${target}`)
        insertion = targetIndex
      } else if (dropPosition === 'after') {
        assert(targetIndex >= 0, `Sibling not found: ${target}`)
        insertion = targetIndex + 1
      }
    }
    const index = await this.#insertionIndex(siblings, insertion, moving)
    for (const entry of moving) {
      let parent: TransactionEntry | undefined
      if (action === Permission.Move && parentId) {
        parent = await this.#firstEntry({
          id: parentId,
          locale: entry.locale,
          main: true
        })
        assert(parent, `Parent not found: ${parentId}`)
        assert(!entry.seeded, `Cannot move seeded entry ${entry.filePath}`)
        assert(
          !parent.parents.includes(id) && parent.id !== id,
          'Cannot move entry into its own children'
        )
        this.#policy.assert(Permission.Move, parent)
        const parentType = config.schema[parent.type]
        const childType = config.schema[entry.type]
        assert(
          Config.typeContains(config, parentType, childType),
          `Parent of type ${parent.type} does not allow children of type ${entry.type}`
        )
      }
      const parentDir = await this.#parentDir(
        parentId,
        entry.locale,
        workspace,
        root,
        parent
      )
      // Siblings must never share a path: dedupe like create and update do,
      // otherwise the moved file would overwrite its sibling.
      const path =
        action === Permission.Move
          ? await this.#availablePath(entry.path, {
              id,
              parentId,
              root,
              workspace,
              locale: entry.locale
            })
          : entry.path
      const childrenDir = paths.join(parentDir, path)
      const filePath = entryVersionFile(childrenDir, entry.versionStatus)
      if (action === Permission.Move) {
        this.#sourceTransaction.remove(entry.filePath)
        this.#sourceTransaction.rename(entry.childrenDir, childrenDir)
      }
      const record = createRecord(
        {
          ...entry,
          index,
          root,
          workspace,
          parentId,
          data: aliasDataByFilePath.get(entry.filePath) ?? entry.data
        },
        entry.versionStatus
      )
      if (entry.versionStatus !== 'published' && path !== entry.path)
        record.path = path
      this.#addRecord(filePath, record)
    }
    for (const update of aliasUpdates) {
      // The moved entry itself was written above, at its available path
      if (update.filePath === undefined || update.data === update.entry.data)
        continue
      this.#addRecord(
        update.filePath,
        createRecord(
          {
            ...update.entry,
            root,
            workspace,
            data: update.data
          },
          update.entry.versionStatus
        )
      )
    }
    this.#messages.push(this.#report('move', moving[0].title))
  }

  async remove({id, locale, status}: Op<RemoveMutation>): Promise<void> {
    assert(id, 'Remove mutation is missing an id')
    const versions = await this.#versions(id)
    const found = versions.filter(
      entry =>
        (locale === undefined || entry.locale === locale) &&
        (status === undefined || entry.versionStatus === status)
    )
    // Permissions can be scoped to a locale, each removed version must allow it
    for (const entry of found) this.#policy.assert(Permission.Delete, entry)
    const remaining = versions.filter(entry => !found.includes(entry))
    // Files of the versions that remain stay: discarding the draft of a media
    // file must not remove the file its published version points to
    const skipLocations = new Set(remaining.map(entry => entry.data.location))
    // The versions of a language share their children, which stay while one
    // of them remains
    const skipDirs = new Set(remaining.map(entry => entry.childrenDir))
    for (const entry of found) {
      if (entry.versionStatus === 'published')
        assert(!entry.seeded, `Cannot remove seeded entry ${entry.filePath}`)
      this.#sourceTransaction.remove(entry.filePath)
      if (this.#isFile(entry.type) && !skipLocations.has(entry.data.location)) {
        skipLocations.add(entry.data.location)
        this.#removeMediaFile(entry)
      }
      if (skipDirs.has(entry.childrenDir)) continue
      skipDirs.add(entry.childrenDir)
      const descendants = await this.#findEntries({
        workspace: entry.workspace,
        root: entry.root,
        filePath: {startsWith: `${entry.childrenDir}/`}
      })
      for (const child of descendants) {
        this.#policy.assert(Permission.Delete, child)
        if (child.versionStatus === 'published')
          assert(!child.seeded, `Cannot remove seeded entry ${child.filePath}`)
        if (this.#isFile(child.type)) this.#removeMediaFile(child)
      }
      this.#sourceTransaction.remove(entry.childrenDir)
    }
    const info = found[0]
    if (info) this.#messages.unshift(this.#report('remove', info.title))
  }

  removeFile(mutation: Op<RemoveFileMutation>): void {
    this.#policy.assert(Permission.Delete)
    assert(mutation.location, 'Missing location')
    this.#messages.push(this.#report('remove', mutation.location))
    this.#fileChanges.push({op: 'removeFile', ...mutation})
  }

  uploadFile(mutation: Op<UploadFileMutation>): void {
    this.#policy.assert(Permission.Upload)
    this.#fileChanges.push({op: 'uploadFile', ...mutation})
  }

  #uploadedFile(location: string): boolean {
    return this.#fileChanges.some(
      change => change.op === 'uploadFile' && change.location === location
    )
  }

  #description(): string {
    return this.#messages
      .map((message, index, all) => {
        if (index) return message
        const suffix =
          all.length > 1 ? ` (and ${all.length - 1} other edits)` : ''
        return message + suffix
      })
      .join('\n')
  }

  async toRequest(): Promise<CommitRequest> {
    this.#assertOpen()
    const {changes} = await bundleContents(
      this.#workingSource,
      this.#fromTree.diff(this.#workingTree)
    )
    return {
      fromSha: this.#fromTree.sha,
      intoSha: this.#workingTree.sha,
      description: this.#description(),
      changes: this.#fileChanges.concat(commitChanges(changes))
    }
  }

  async close(): Promise<void> {
    this.#closed = true
  }

  [Symbol.asyncDispose](): Promise<void> {
    return this.close()
  }

  async #flush(): Promise<void> {
    const {from, into, changes} = await this.#sourceTransaction.compile(
      this.#workingTree
    )
    const batch: ChangesBatch = {fromSha: from.sha, changes}
    if (changes.length) {
      await this.#workingSource.applyChangesTo(batch, into)
      const result = await this.#workingDatabase.syncWith(this.#workingSource)
      for (const id of result.changedEntryIds) this.#changedEntryIds.add(id)
    }
    this.#workingTree = into
  }

  #addRecord(filePath: string, record: Record<string, unknown>): void {
    this.#sourceTransaction.add(
      filePath,
      new TextEncoder().encode(JSON.stringify(record, null, 2))
    )
  }

  async #rename(
    id: string,
    locale: string | null,
    path: string
  ): Promise<void> {
    const versions = await this.#versions(id, locale)
    for (const version of versions) {
      this.#sourceTransaction.rename(
        version.filePath,
        paths.join(
          version.parentDir,
          entryVersionFile(path, version.versionStatus)
        )
      )
      this.#sourceTransaction.rename(
        version.childrenDir,
        paths.join(version.parentDir, path)
      )
    }
  }

  /**
   * The fractional index the moved entry takes between its new siblings.
   * Siblings with colliding indexes are reindexed first.
   */
  async #insertionIndex(
    siblings: ReadonlyArray<Sibling>,
    insertion: number,
    moving: ReadonlyArray<TransactionEntry>
  ): Promise<string> {
    const duplicateIndexes =
      new Set(siblings.map(entry => entry.index)).size !== siblings.length
    if (!duplicateIndexes)
      return generateKeyBetween(
        siblings[insertion - 1]?.index ?? null,
        siblings[insertion]?.index ?? null
      )
    const ordered = siblings.slice()
    ordered.splice(insertion, 0, moving[0])
    for (const sibling of ordered)
      this.#policy.assert(Permission.Reorder, sibling)
    const generated = generateNKeysBetween(null, null, ordered.length)
    for (const [position, sibling] of ordered.entries()) {
      const versions = await this.#versions(sibling.id)
      for (const version of versions)
        this.#addRecord(
          version.filePath,
          createRecord(
            {...version, index: generated[position]},
            version.versionStatus
          )
        )
    }
    return generated[insertion]
  }

  async #availablePath(
    path: string,
    location: EntryLocation & {id: string}
  ): Promise<string> {
    const conflicting = await this.#workingDatabase.find({
      ...siblingsOf(location),
      id: {isNot: location.id},
      path: {or: [path, {startsWith: `${path}-`}]},
      select: Entry.path
    })
    const suffix = pathSuffix(path, conflicting)
    return suffix === undefined ? path : `${path}-${suffix}`
  }

  async #assertUniqueUrls(candidate: UrlCandidate): Promise<void> {
    const url = await this.#resolvedUrl(candidate)
    const scope = this.#isFile(candidate.type)
      ? {}
      : {workspace: candidate.workspace, root: candidate.root}
    const select = {
      id: Entry.id,
      locale: Entry.locale,
      workspace: Entry.workspace,
      root: Entry.root
    }
    const conflict = (
      found: {
        id: string
        locale: string | null
        workspace: string
        root: string
      },
      conflictUrl: string,
      alias?: EntryUrlConflictErrorInfo['alias']
    ) =>
      new EntryUrlConflictError({
        url: conflictUrl,
        entryId: found.id,
        workspace: found.workspace,
        root: found.root,
        ...(found.id === candidate.id ? {locale: found.locale} : undefined),
        ...(alias ? {alias} : undefined)
      })
    // Translations share their id and may share their url, eg. when every
    // language is served from its own domain
    const sameUrl = (
      await this.#workingDatabase.find({...scope, url, select})
    ).find(entry => entry.id !== candidate.id)
    if (sameUrl) throw conflict(sameUrl, url)
    if (candidate.locale === null) return
    const translations = (
      await this.#workingDatabase.find({
        ...scope,
        id: candidate.id,
        select: {...select, url: Entry.url, aliases: Entry.aliases}
      })
    ).filter(entry => entry.locale !== candidate.locale)
    if (translations.length === 0) return
    const aliasUrls = aliasUrlsFromData(candidate.data)
    for (const translation of translations) {
      // Without the locale in the url, the languages don't share a set of urls
      // and the same url or alias in two of them is fine
      if (!(await this.#urlHasLocale(candidate, translation.locale))) continue
      const translationAliases = (translation.aliases ?? []).map(
        alias => alias.url
      )
      if (translationAliases.includes(url))
        throw conflict(translation, url, 'existing')
      const ofUrl = aliasUrls.find(alias => alias === translation.url)
      if (ofUrl) throw conflict(translation, ofUrl, 'candidate')
      const shared = aliasUrls.find(alias => translationAliases.includes(alias))
      if (shared) {
        // Name the language the old url doesn't belong to, which is the one
        // it was copied into: the one whose url has less in common with it
        const own = commonPrefixLength(shared, url)
        const other = commonPrefixLength(shared, translation.url)
        throw conflict(
          translation,
          shared,
          own > other ? 'existing' : own < other ? 'candidate' : 'shared'
        )
      }
    }
  }

  /**
   * Archiving or deleting a page can redirect its url to another page, marked
   * with its id. Publishing it again takes its url back.
   */
  async #releaseRedirects(candidate: UrlCandidate): Promise<void> {
    if (this.#isFile(candidate.type)) return
    const url = await this.#resolvedUrl(candidate)
    const holders = await this.#findEntries({
      workspace: candidate.workspace,
      alias: url,
      id: {isNot: candidate.id}
    })
    for (const holder of holders) {
      const data = withoutRedirect(holder.data, url, candidate.id)
      if (data === holder.data) continue
      this.#addRecord(
        holder.filePath,
        createRecord({...holder, data}, holder.versionStatus)
      )
    }
  }

  async #urlHasLocale(
    candidate: UrlCandidate,
    otherLocale: string | null
  ): Promise<boolean> {
    if (candidate.url !== undefined) return true
    const parentPaths =
      candidate.parentPaths ??
      (await this.#parentPaths(candidate.parentId, candidate.locale))
    const [own, other] = await Promise.all([
      this.#resolvedUrl({...candidate, parentPaths}),
      this.#resolvedUrl({...candidate, parentPaths, locale: otherLocale})
    ])
    return own !== other
  }

  async #resolvedUrl(candidate: UrlCandidate): Promise<string> {
    const type = this.#workingDatabase.config.schema[candidate.type]
    assert(type, `Type not found: ${candidate.type}`)
    if (candidate.url !== undefined) return candidate.url
    return entryUrl(type, {
      config: this.#workingDatabase.config,
      path: candidate.path,
      parentPaths:
        candidate.parentPaths ??
        (await this.#parentPaths(candidate.parentId, candidate.locale)),
      locale: candidate.locale,
      status: 'published',
      workspace: candidate.workspace,
      root: candidate.root,
      data: candidate.data
    })
  }

  async #dataWithPreviousUrlAlias(
    candidate: UrlCandidate,
    previous: Entry | undefined
  ): Promise<Record<string, unknown>> {
    if (!previous) return candidate.data
    const [previousUrl, currentUrl] = await Promise.all([
      this.#resolvedUrl(previous),
      this.#resolvedUrl(candidate)
    ])
    if (previousUrl === currentUrl) return candidate.data
    const type = this.#workingDatabase.config.schema[candidate.type]
    assert(type, `Type not found: ${candidate.type}`)
    return dataWithUrlAlias(type, candidate.data, previousUrl, currentUrl)
  }

  /**
   * Changing a version needs the update permission on it and on each field
   * that changes. Values compare as an editor sees them, stored values over
   * initial values, so a save of the whole entry only checks what it changes.
   */
  #assertUpdate(entry: TransactionEntry, data: Record<string, unknown>): void {
    this.#policy.assert(Permission.Update, entry)
    const type = this.#workingDatabase.config.schema[entry.type]
    assert(type, `Type not found: ${entry.type}`)
    const before = Type.withInitialValue(type, entry.data)
    const after = Type.withInitialValue(type, data)
    for (const key of new Set([...keys(before), ...keys(after)])) {
      if (JSON.stringify(before[key]) === JSON.stringify(after[key])) continue
      if (key === 'metadata' && onlyStampsAudit(before[key], after[key]))
        continue
      const field = Type.field(type, key)
      for (const path of changedPaths(key, field, before[key], after[key]))
        this.#policy.assert(Permission.Update, {...entry, field: path})
    }
  }

  /**
   * Carry over the previous URL as an alias, release its redirects, share
   * translated fields and guard URL uniqueness for an entry that is about to
   * be published.
   */
  async #publishedData(
    candidate: UrlCandidate,
    previous: Entry | undefined,
    moving = false
  ): Promise<Record<string, unknown>> {
    const data = await this.#dataWithPreviousUrlAlias(candidate, previous)
    const {locale} = candidate
    // Moved descendants are written from the data they had, which would put
    // a released alias back
    if (!moving) await this.#releaseRedirects(candidate)
    if (!moving && locale !== null)
      await this.#persistSharedFields(
        candidate.id,
        locale,
        candidate.type,
        data
      )
    await this.#assertUniqueUrls({...candidate, data})
    return data
  }

  async #parentDir(
    parentId: string | null,
    locale: string | null,
    workspace: string,
    root: string,
    known?: TransactionEntry
  ): Promise<string> {
    const parent =
      known ??
      (parentId
        ? await this.#firstEntry({id: parentId, locale, main: true})
        : undefined)
    return parent
      ? parent.childrenDir
      : Config.filePath(this.#workingDatabase.config, workspace, root, locale)
  }

  async #parentPaths(
    parentId: string | null,
    locale: string | null
  ): Promise<Array<string>> {
    if (!parentId) return []
    const parent = await this.#firstEntry({id: parentId, locale, main: true})
    assert(parent, `Missing parent language node`)
    const ids = parent.parents.concat(parent.id)
    const entries = (await this.#workingDatabase.find({
      id: {in: ids},
      locale,
      main: true,
      status: 'all',
      select: {id: Entry.id, path: Entry.path}
    })) as Array<{id: string; path: string}>
    const pathById = new Map(entries.map(entry => [entry.id, entry.path]))
    return ids.map(id => {
      const path = pathById.get(id)
      assert(path !== undefined, `Missing parent language node`)
      return path
    })
  }

  async #persistSharedFields(
    id: string,
    locale: string,
    type: string,
    data: Record<string, unknown>
  ): Promise<void> {
    const typeInstance = this.#workingDatabase.config.schema[type]
    assert(typeInstance, `Type not found: ${type}`)
    if (!Type.sharedData(typeInstance, data)) return
    const translations = (await this.#versions(id)).filter(
      entry => entry.locale !== locale
    )
    for (const translation of translations) {
      // Each language keeps what its fields do not share, eg. the texts of
      // a shared form
      const shared = Type.sharedData(typeInstance, data, translation.data)!
      // Leave translations alone unless a shared value actually changed
      const changed = entries(shared).some(
        ([key, value]) =>
          JSON.stringify(value) !== JSON.stringify(translation.data[key])
      )
      if (!changed) continue
      this.#assertUpdate(translation, {...translation.data, ...shared})
      this.#addRecord(
        translation.filePath,
        createRecord(
          {
            id,
            type: translation.type,
            index: translation.index,
            path: translation.path,
            seeded: translation.seeded,
            data: {...translation.data, ...shared}
          },
          translation.versionStatus
        )
      )
    }
  }

  async #moveUrlAliasUpdates(
    target: MoveTarget,
    moving: ReadonlyArray<TransactionEntry>
  ): Promise<Array<MoveUrlAliasUpdate>> {
    const published = moving.filter(
      entry => entry.versionStatus === 'published'
    )
    const descendants = Array<TransactionEntry>()
    for (const entry of published)
      descendants.push(
        ...(await this.#findEntries({
          status: 'published',
          filePath: {startsWith: `${entry.childrenDir}/`}
        }))
      )
    const updates = Array<MoveUrlAliasUpdate>()
    for (const entry of published.concat(descendants)) {
      const moved = moving.find(
        candidate => candidate.locale === entry.locale && candidate.main
      )
      assert(moved, `Missing moved entry language node`)
      const isMoved = entry.id === target.id
      const data = await this.#publishedData(
        {
          id: entry.id,
          type: entry.type,
          path: entry.path,
          parentId: isMoved ? target.parentId : entry.parentId,
          parentPaths: await this.#movedParentPaths(entry, target, moved),
          workspace: target.workspace,
          root: target.root,
          locale: entry.locale,
          data: entry.data
        },
        entry,
        true
      )
      updates.push({
        entry,
        data,
        // The moved entry is written by `move` at its deduped path
        filePath: isMoved
          ? undefined
          : await this.#movedFilePath(entry, target, moved)
      })
    }
    return updates
  }

  async #movedParentPaths(
    entry: TransactionEntry,
    target: MoveTarget,
    moved: TransactionEntry
  ): Promise<Array<string>> {
    const newParentPaths = await this.#parentPaths(
      target.parentId,
      entry.locale
    )
    if (entry.id === target.id) return newParentPaths
    const [currentParentPaths, previousParentPaths] = await Promise.all([
      this.#parentPaths(entry.parentId, entry.locale),
      this.#parentPaths(moved.parentId, entry.locale)
    ])
    const previousPrefix = previousParentPaths.concat(moved.path)
    const nextPrefix = newParentPaths.concat(moved.path)
    assert(
      previousPrefix.every(
        (segment, index) => currentParentPaths[index] === segment
      ),
      `Moved child is outside moved entry path`
    )
    return nextPrefix.concat(currentParentPaths.slice(previousPrefix.length))
  }

  /** The file path a descendant of the moved entry ends up at. */
  async #movedFilePath(
    entry: TransactionEntry,
    target: MoveTarget,
    moved: TransactionEntry
  ): Promise<string> {
    const parentDir = await this.#parentDir(
      target.parentId,
      entry.locale,
      target.workspace,
      target.root
    )
    const nextPrefix = paths.join(parentDir, moved.path)
    assert(
      entry.filePath === moved.childrenDir ||
        entry.filePath.startsWith(`${moved.childrenDir}/`),
      `Moved child file is outside moved entry directory`
    )
    const suffix = entry.filePath
      .slice(moved.childrenDir.length)
      .replace(/^\//, '')
    return paths.join(nextPrefix, suffix)
  }

  /** Query entry versions, including every status unless the query says so. */
  #findEntries(query: QuerySettings): Promise<Array<TransactionEntry>> {
    return this.#workingDatabase.find({
      status: 'all',
      ...query,
      select: EntrySelection
    }) as Promise<Array<TransactionEntry>>
  }

  async #firstEntry(
    query: QuerySettings
  ): Promise<TransactionEntry | undefined> {
    return (
      ((await this.#workingDatabase.first({
        status: 'all',
        ...query,
        select: EntrySelection
      })) as TransactionEntry | null) ?? undefined
    )
  }

  /**
   * An edit started from the `base` version saves over the version the
   * dashboard shows, the draft if there is one. Another version means it was
   * saved meanwhile. A removed version is saved again, as without a base.
   */
  #assertBase(
    versions: Array<TransactionEntry>,
    locale: string | null,
    base: string | undefined
  ) {
    if (!base) return
    const current = versions.find(
      version => version.locale === locale && version.active
    )
    if (current && current.fileHash !== base)
      throw new EntryConflictError({
        entryId: current.id,
        locale,
        fileHash: current.fileHash
      })
  }

  #versions(
    id: string,
    locale?: string | null
  ): Promise<Array<TransactionEntry>> {
    return this.#findEntries({
      versionStatus: {in: entryStatuses},
      id,
      locale
    })
  }

  #siblings(location: EntryLocation): Promise<Array<Sibling>> {
    return this.#workingDatabase.find({
      ...siblingsOf(location),
      select: SiblingSelection
    })
  }

  /** The index of the sibling at either end of the location's order. */
  async #siblingIndex(
    location: EntryLocation,
    direction: 'asc' | 'desc'
  ): Promise<string | null> {
    // Sibling order (index, then file path), compared as stored
    const orderBy = [Entry.index, Entry.filePath].map(field =>
      direction === 'asc'
        ? {asc: field, caseSensitive: true}
        : {desc: field, caseSensitive: true}
    )
    return this.#workingDatabase.first({
      ...siblingsOf(location),
      orderBy,
      select: Entry.index
    })
  }

  /** Whether entries of a type are uploaded files, see `Config.file` */
  #isFile(type: string): boolean {
    return isFileType(this.#workingDatabase.config.schema[type])
  }

  #removeMediaFile(entry: Entry): void {
    const location = entry.data.location
    if (typeof location !== 'string') return
    this.removeFile({
      location: MediaLocation.storagePath(
        this.#workingDatabase.config,
        entry.workspace,
        location
      )
    })
  }

  #report(op: string, title: string): string {
    return `(${op}) ${title}`
  }

  #assertOpen(): void {
    if (this.#closed) throw new Error('EntryTransaction is closed')
  }
}

function withStatus<T extends Entry>(
  versions: Array<T>,
  status: EntryStatus
): T | undefined {
  return versions.find(version => version.versionStatus === status)
}

/** Whether a version has a schedule for the action whose time has come */
function isDue(version: Entry | undefined, action: ScheduleAction): boolean {
  const schedule = version && EntrySchedule.read(version.data, action)
  return Boolean(schedule && EntrySchedule.isDue(schedule))
}

/**
 * Data without a schedule set by the editor, with the schedule the version it
 * replaces has for its status
 */
function keepSchedule(
  data: Record<string, unknown>,
  status: EntryStatus,
  replaced: Entry | undefined
): Record<string, unknown> {
  const result = EntrySchedule.strip(data)
  if (!replaced || status === 'archived') return result
  const key = EntrySchedule.keys[status === 'draft' ? 'publish' : 'unpublish']
  const schedule = replaced.data[key]
  return schedule === undefined ? result : {...result, [key]: schedule}
}

function commonPrefixLength(a: string, b: string): number {
  let length = 0
  while (length < a.length && a[length] === b[length]) length++
  return length
}

/**
 * `data` with the values of `shared` it is missing, also inside an object
 * that holds shared fields, without moving the keys it has
 */
function withMissing(
  data: Record<string, unknown>,
  shared: Record<string, unknown>
): Record<string, unknown> {
  let result = data
  for (const [key, value] of entries(shared)) {
    const own = data[key]
    const next =
      own === undefined
        ? value
        : isRecord(own) && isRecord(value)
          ? withMissing(own, value)
          : own
    if (next === own) continue
    if (result === data) result = {...data}
    result[key] = next
  }
  return result
}
