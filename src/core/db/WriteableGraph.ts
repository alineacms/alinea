import type {Infer} from '#/index.js'
import type {Type} from '#/core/Type.js'
import {assert} from '#/core/util/Assert.js'
import type {UploadMetadata, UploadResponse} from '../Connection.js'
import type {
  EntryReferenceQuery,
  EntryReferenceResult
} from './EntryReference.js'
import {Config} from '../Config.js'
import {Entry} from '../Entry.js'
import type {EntryFields} from '../EntryFields.js'
import {Graph, type InferProjection, type Projection} from '../Graph.js'
import {MediaFile} from '../media/MediaTypes.js'
import {Policy, WriteablePolicy} from '../Role.js'
import {getScope} from '../Scope.js'
import type {Mutation} from './Mutation.js'
import {
  ArchiveOperation,
  type ArchiveQuery,
  CreateOp,
  type CreateQuery,
  DeleteOp,
  DiscardOp,
  type DiscardQuery,
  MoveOperation,
  type MoveQuery,
  type Operation,
  PublishOperation,
  type PublishQuery,
  ScheduleOperation,
  type ScheduleQuery,
  UnpublishOperation,
  type UnpublishQuery,
  UpdateOperation,
  type UpdateQuery,
  UploadOperation,
  type UploadQuery
} from './Operation.js'

export abstract class WriteableGraph extends Graph {
  abstract mutate(mutations: Array<Mutation>): Promise<{sha: string}>
  abstract prepareUpload(
    file: string,
    metadata?: UploadMetadata
  ): Promise<UploadResponse>

  referencesTo(query: EntryReferenceQuery): Promise<EntryReferenceResult> {
    throw new Error('Entry references are not supported on this graph')
  }

  async create<Definition, Selection extends Projection>(
    create: CreateQuery<Definition> & {select: Selection}
  ): Promise<InferProjection<Selection>>
  async create<Definition>(
    create: CreateQuery<Definition>
  ): Promise<EntryFields & Infer<Type<Definition>>>
  async create<Definition>(
    create: CreateQuery<Definition> & {select?: Projection}
  ) {
    const op = new CreateOp(create)
    await this.commit(op)
    const status =
      create.status === 'draft'
        ? 'preferDraft'
        : create.status === 'archived'
          ? 'archived'
          : 'preferPublished'
    if (create.select)
      return this.get({
        id: op.id,
        type: create.type,
        locale: create.locale,
        status,
        select: create.select
      })
    return this.get({
      id: op.id,
      type: create.type,
      locale: create.locale,
      status
    })
  }

  async update<Definition>(
    update: UpdateQuery<Definition>
  ): Promise<EntryFields & Infer<Type<Definition>>> {
    const op = new UpdateOperation<Definition>(update)
    await this.commit(op)
    return this.get({
      type: update.type,
      id: update.id,
      locale: update.locale ?? null,
      status: update.status ?? 'published'
    }) as Promise<EntryFields & Infer<Type<Definition>>>
  }

  async remove(...entryIds: Array<string>): Promise<void> {
    await this.commit(new DeleteOp(entryIds))
  }

  async publish(publish: PublishQuery): Promise<void> {
    await this.commit(new PublishOperation(publish))
  }

  async unpublish(unpublish: UnpublishQuery): Promise<void> {
    await this.commit(new UnpublishOperation(unpublish))
  }

  async archive(archive: ArchiveQuery): Promise<void> {
    await this.commit(new ArchiveOperation(archive))
  }

  /**
   * Publish the draft or unpublish the published version at a later time,
   * see `EntrySchedule`
   */
  async schedule(schedule: ScheduleQuery): Promise<void> {
    await this.commit(new ScheduleOperation(schedule))
  }

  async move(query: MoveQuery) {
    const op = new MoveOperation(query)
    await this.commit(op)
    return this.get({
      id: query.id,
      select: {index: Entry.index},
      status: 'preferDraft'
    })
  }

  async discard(query: DiscardQuery) {
    const op = new DiscardOp(query)
    await this.commit(op)
  }

  async upload(query: UploadQuery) {
    const op = new UploadOperation(query)
    await this.commit(op)
    // Every file type has the data of an upload, typed as a media file
    const fileTypes = Config.fileTypes(this.config)
    // A folder can be a draft, the file is found in it all the same
    return this.get({
      type: fileTypes,
      id: op.id,
      status: 'preferDraft'
    }) as Promise<EntryFields & Infer<typeof MediaFile>>
  }

  async commit(...operations: Array<Operation>) {
    const mutations = await Promise.all(operations.map(op => op.task(this)))
    await this.mutate(mutations.flat())
  }

  async createPolicy(forRoles: Array<string>): Promise<Policy> {
    const roles = this.config.roles ?? {}
    let result = Policy.ALLOW_NONE
    for (const name of forRoles) {
      const role = roles[name]
      assert(role, `Role ${name} not found in config`)
      const policy = new WriteablePolicy(getScope(this.config))
      await role.permissions(policy, this)
      result = result.concat(policy)
    }
    return result
  }
}
