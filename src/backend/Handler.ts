import {
  type FormAccess,
  type FormRequestOptions,
  databaseStore,
  editorPermission,
  handleFormRequest,
  isFormRequest,
  isVisitorRequest
} from '#/backend/FormRequests.js'
import {removeFiles} from '#/backend/FormSubmit.js'
import {hasForm} from '#/backend/FormLoad.js'
import {JWTPreviews} from '#/backend/util/JWTPreviews.js'
import {CloudRemote} from '#/cloud/CloudRemote.js'
import {
  BLOB_SEQUENCE_CONTENT_TYPE,
  encodeBlobSequence
} from '#/core/BlobTransport.js'
import type {CMS} from '#/core/CMS.js'
import {Config} from '#/core/Config.js'
import type {
  AuthedContext,
  DraftTransport,
  RemoteConnection,
  RequestContext
} from '#/core/Connection.js'
import {
  configFingerprintHeader,
  developmentKeyHeader
} from '#/core/Connection.js'
import type {LocalStore} from '#/core/db/LocalStore.js'
import {loggedSync} from '#/core/db/SyncStats.js'
import type {DashboardEntry} from '#/core/DashboardEntry.js'
import type {FormsOptions} from '#/core/Forms.js'
import {
  committedEntries,
  type RemovedEntry,
  removedEntries
} from './CommitEntries.js'
import type {Mutation} from '#/core/db/Mutation.js'
import type {DraftKey} from '#/core/Draft.js'
import type {EntryRecord} from '#/core/EntryRecord.js'
import {Entry} from '#/core/Entry.js'
import type {GraphQuery} from '#/core/Graph.js'
import {ErrorCode, HttpError} from '#/core/HttpError.js'
import {EntryConflictError} from '#/core/db/EntryConflictError.js'
import {OutdatedDashboardError} from '#/core/OutdatedDashboardError.js'
import {MediaLocation} from '#/core/media/MediaLocation.js'
import {FileData} from '#/core/media/MediaTypes.js'
import {assertUploadSize} from '#/core/media/UploadLimits.js'
import {Permission, Policy, type Resource} from '#/core/Role.js'
import {getScope} from '#/core/Scope.js'
import {createShareId, type EntryShare, type SharedEntry} from '#/core/Share.js'
import {ShaMismatchError} from '#/core/source/ShaMismatchError.js'
import {type RemoteSource, sourceFromTree} from '#/core/source/Source.js'
import type {User, UserInput} from '#/core/User.js'
import {base64} from '#/core/util/Encoding.js'
import {within} from '#/core/util/Async.js'
import {isRecord} from '#/core/util/Objects.js'
import {fileVersions} from '#/core/util/EntryFilenames.js'
import {isAbsolute, normalize, relative} from '#/core/util/Paths.js'
import {array, nullable, number, object, optional, string} from 'cito'
import PLazy from 'p-lazy'
import {InvalidCredentialsError, MissingCredentialsError} from './Auth.js'
import {HandleAction} from './HandleAction.js'
import type {
  FailedScheduledChange,
  ScheduledChange,
  ScheduleStatus
} from '#/core/EntrySchedule.js'
import {dueSchedules, scheduleUser} from './Schedule.js'
import {proxyMediaUrl} from './api/ProxyMedia.js'
import {applyPreview, decodePreviewRequest} from './resolver/ParsePreview.js'
import {createThrottledSync, syncWait} from './util/Syncable.js'

const PrepareBody = object({
  filename: string,
  size: optional(number)
})

const ShareBody = object({
  entryId: string,
  locale: nullable(string)
})

export interface Handler {
  (request: Request, context: RequestContext): Promise<Response>
}

export type HookResponse<T = void> = void | T | Promise<void | T>

export interface BeforeCommitContext {
  mutations: ReadonlyArray<Mutation>
  /** The user committing the mutations */
  user: User
}

export interface AfterCommitContext extends BeforeCommitContext {
  sha: string
  /**
   * The entries the mutations changed as they are after the commit: the
   * latest version in each locale
   */
  entries: Array<DashboardEntry>
  /** Entries that no longer exist after the commit, with the url they had */
  removed: Array<RemovedEntry>
}

export interface HandlerHooks {
  beforeCommit?(
    context: BeforeCommitContext
  ): HookResponse<ReadonlyArray<Mutation>>
  afterCommit?(context: AfterCommitContext): HookResponse
}

export interface HandlerOptions extends HandlerHooks {
  cms: CMS
  db: LocalStore | Promise<LocalStore>
  remote?: (context: RequestContext) => RemoteConnection
  /** Log why and how long each sync took, for a deployed handler */
  logSyncs?: boolean
  /** How submissions of forms are handled, eg. the mailer of their mails */
  forms?: FormsOptions
  forwardMutations?(
    request: Request,
    context: AuthedContext
  ): Promise<Response | undefined>
  /**
   * Hands the requests about forms to another handler, as the dev server
   * does to let the app answer them with its own options. Requests of
   * editors are checked here first.
   * @internal
   */
  forwardForms?(request: Request): Promise<Response>
}

export function createHandler({
  cms,
  remote = context => new CloudRemote(context, cms.config),
  db,
  forwardMutations,
  forwardForms,
  logSyncs = false,
  forms,
  ...hooks
}: HandlerOptions): Handler {
  const throttle = createThrottledSync()
  // Submissions are kept in forms.database when it is set, eg. for content
  // on alinea.cloud, otherwise by the backend
  const ownStore = databaseStore(forms)
  // The config this handler was generated with, read once: its database is
  // replaced by the next deploy rather than changed
  let builtWith: Promise<string | undefined> | undefined
  function configFingerprint(local: LocalStore) {
    if (process.env.ALINEA_DEV_SERVER) return Promise.resolve(undefined)
    return (builtWith ??= Promise.resolve(local.configFingerprint?.()).catch(
      () => undefined
    ))
  }

  /**
   * Whether the request comes from a dashboard built with another config
   * than this handler, as after a deploy: its fields may no longer match. A
   * side that does not know its config is never outdated.
   */
  async function fromOutdatedDashboard(request: Request, local: LocalStore) {
    const server = await configFingerprint(local)
    const dashboard = request.headers.get(configFingerprintHeader)
    return Boolean(server && dashboard && server !== dashboard)
  }

  /** Answer with the config this handler was built with, see `Client`. */
  return async function handleWithConfig(
    request: Request,
    context: RequestContext
  ): Promise<Response> {
    const response = await handle(request, context)
    const server = await configFingerprint(await db)
    if (!server) return response
    try {
      response.headers.set(configFingerprintHeader, server)
      return response
    } catch {
      // Some responses, such as redirects, have immutable headers
      return response
    }
  }

  async function handle(
    request: Request,
    context: RequestContext
  ): Promise<Response> {
    const dev = process.env.ALINEA_DEV_SERVER
    const local = await db
    const simulateLatency = process.env.ALINEA_LATENCY

    if (simulateLatency) await new Promise(resolve => setTimeout(resolve, 2000))

    /** Reads keep serving the current content when the remote is unreachable. */
    async function syncForRead(sync: Promise<unknown>): Promise<void> {
      try {
        await within(sync, syncWait)
      } catch (error) {
        console.warn(
          `Alinea could not sync with the remote, serving current content: ${
            error instanceof Error ? error.message : String(error)
          }`
        )
      }
    }

    /** Log why and how long each sync took, except with files on disk. */
    function sync(remote: RemoteSource, reason: string): Promise<string> {
      if (dev || !logSyncs) return local.syncWith(remote)
      return loggedSync(local, remote, reason)
    }

    async function periodicSync(cnx: RemoteConnection, syncInterval?: number) {
      if (dev) return
      // Waits outside the throttle: reads queued behind a hung sync answer too
      return syncForRead(throttle(() => sync(cnx, 'interval'), syncInterval))
    }

    try {
      const previews = new JWTPreviews(context.apiKey)
      const url = new URL(request.url)
      const params = url.searchParams
      const auth = params.get('auth')
      let cnx = remote(context)
      const submissions = () => ownStore ?? cnx
      /** The ids of entries with a form that the mutations remove */
      async function removedForms(
        mutations: ReadonlyArray<Mutation>
      ): Promise<Array<string>> {
        const ids = new Set(
          mutations.flatMap(mutation =>
            mutation.op === 'remove' && mutation.id ? [mutation.id] : []
          )
        )
        const result = Array<string>()
        for (const id of ids) {
          const type = await local.first({
            id,
            status: 'all',
            select: Entry.type
          })
          if (type && hasForm(cms.config.schema[type])) result.push(id)
        }
        return result
      }
      /** The submissions of form entries that were removed go with them */
      async function removeSubmissionsOf(removed: Array<string>) {
        const api = submissions()
        if (removed.length === 0 || !api.deleteSubmission) return
        for (const id of removed) {
          // Removing a draft or a translation leaves the entry
          const left = await local.first({id, status: 'all', select: Entry.id})
          if (left) continue
          try {
            await removeFiles(
              forms ?? {},
              await api.deleteSubmission.call(api, id)
            )
          } catch (error) {
            console.error('Alinea could not remove submissions', error)
          }
        }
      }
      /**
       * The languages of the form entry the editor may do this with, as
       * a role can be limited to some of them
       */
      async function authorize(
        entryId: string,
        permission: Permission
      ): Promise<FormAccess> {
        const user = expectUser()
        const versions = await local.find({
          id: entryId,
          status: 'preferPublished',
          select: historyResource
        })
        if (versions.length === 0)
          throw new HttpError(ErrorCode.NotFound, 'Entry not found')
        const policy = await user.policy()
        const allowed = versions.filter(version =>
          policy.check(permission, version)
        )
        if (allowed.length === 0) policy.assert(permission, versions[0])
        if (allowed.length === versions.length) return 'all'
        return allowed.map(version => version.locale)
      }
      function formOptions(): FormRequestOptions {
        return {
          config: cms.config,
          graph: local,
          api: submissions(),
          forms: forms ?? {},
          secret: context.apiKey,
          handlerUrl: context.handlerUrl,
          dev: context.isDev,
          authorize
        }
      }
      let userCtx: AuthedContext | undefined
      if (auth) {
        return await cnx.authenticate(request, {
          async authenticated(user) {
            try {
              return {
                user: await cnx.enrichUser(user),
                capabilities: await cnx.capabilities()
              }
            } catch (cause) {
              if (cause instanceof HttpError) throw cause
              throw new HttpError(500, 'Failed to complete authentication', {
                cause
              })
            }
          }
        })
      }

      if (
        !params.has('action') &&
        params.has('file') &&
        (request.method === 'GET' || request.method === 'HEAD')
      ) {
        const file = string(params.get('file'))
        const proxy = params.get('delivery') === 'proxy'
        const normalized = normalize(file)
        if (
          isAbsolute(normalized) ||
          normalized === '..' ||
          normalized.startsWith('../')
        )
          throw new HttpError(400, 'Invalid file path')
        await periodicSync(cnx)
        const requestedUrl = Config.filePathname(cms.config, normalized)
        const select = {
          url: Entry.url,
          filePath: Entry.filePath,
          workspace: Entry.workspace,
          location: FileData.location,
          previewUrl: FileData.previewUrl
        }
        const query = {
          type: Config.fileTypes(cms.config),
          status: 'published' as const,
          main: true,
          select
        }
        const entry =
          (await local.first({...query, url: requestedUrl})) ??
          (await local.first({...query, alias: requestedUrl}))
        if (!entry) return new Response('Not found', {status: 404})
        if (entry.url !== requestedUrl && !proxy)
          return new Response(null, {
            status: 308,
            headers: {location: entry.url}
          })
        const wasBuilt = await local.includedAtBuild(entry.filePath)
        const previewUrl = entry.previewUrl
        const location = entry.location
        if (typeof location !== 'string')
          return new Response('Not found', {status: 404})
        const previewSource =
          typeof previewUrl === 'string' && previewUrl
            ? new URL(previewUrl, request.url).href
            : undefined
        async function proxyMedia(source: string, cacheControl: string) {
          const previewEntryId = uploadPreviewEntryId(
            source,
            context.handlerUrl
          )
          let response: Response
          if (previewEntryId && cnx.previewUpload) {
            response = await cnx.previewUpload(previewEntryId)
          } else {
            response = await proxyMediaUrl(
              request,
              new URL(source, request.url)
            )
          }
          return mediaResponse(request, response, cacheControl)
        }
        // In development every media file is on disk
        if (!context.isDev && !wasBuilt && previewSource) {
          if (proxy) return proxyMedia(previewSource, 'private, no-store')
          return redirectFile(previewSource, 'private, no-store')
        }
        const source = MediaLocation.sourceUrl(
          cms.config,
          entry.workspace,
          location
        )
        if (!source || source === requestedUrl)
          return new Response('Not found', {status: 404})
        if (!proxy) return redirectFile(source, 'public, max-age=60')
        // The dev server serves the public dir itself, a deployment serves
        // the files of its own build on the origin that reached it
        const deliveryBase =
          context.publicUrl ??
          (context.isDev ? context.handlerUrl : new URL(request.url))
        return proxyMedia(
          new URL(source, deliveryBase).href,
          'public, max-age=60'
        )
      }

      const action = params.get('action') as HandleAction
      const expectJson = () => {
        const acceptsJson = request.headers
          .get('accept')
          ?.includes('application/json')
        if (!acceptsJson) throw new Response('Expected JSON', {status: 400})
      }

      if (action === HandleAction.Capabilities && request.method === 'GET') {
        expectJson()
        return Response.json(await cnx.capabilities())
      }

      if (action === HandleAction.Upload && request.method === 'GET') {
        const entryId = url.searchParams.get('entryId')
        if (entryId && cnx.previewUpload)
          return await cnx.previewUpload(entryId)
      }

      // Visitors send answers and files of a form from their browser,
      // without credentials
      if (isVisitorRequest(request)) {
        if (forwardForms) return await forwardForms(request)
        // Answers are checked against the form as it is published now
        if (params.get('action') !== HandleAction.FormUpload)
          await periodicSync(cnx, cms.config.syncInterval)
        const response = await handleFormRequest(request, formOptions())
        if (response) return response
      }

      try {
        userCtx = await cnx.verify(request)
        cnx = remote(userCtx)
        userCtx = {
          ...userCtx,
          user: await cnx.enrichUser(userCtx.user)
        }
      } catch (cause) {
        if (cause instanceof MissingCredentialsError) {
          const credential = context.isDev
            ? request.headers.get(developmentKeyHeader)
            : request.headers.get('authorization')?.slice('Bearer '.length)
          if (!context.apiKey)
            throw new MissingCredentialsError('Missing API key', {cause})
          if (credential !== context.apiKey)
            throw new InvalidCredentialsError('Expected matching api key', {
              cause
            })
        } else {
          throw cause
        }
      }

      // User
      if (
        action === HandleAction.User &&
        request.method === 'GET' &&
        !params.has('operation')
      ) {
        expectJson()
        return Response.json(userCtx ? userCtx.user : null)
      }

      const expectUser = () => {
        if (!userCtx) throw new Response('Unauthorized', {status: 401})
        const claims = userCtx.user
        return {
          claims,
          /**
           * The policy of the user, granted from the local content as it is
           * now: roles can grant permissions per entry they find in it
           */
          async policy() {
            const roles = claims.roles
            return !roles ? Policy.ALLOW_NONE : local.createPolicy(roles)
          }
        }
      }

      const body = PLazy.from(() => {
        // The type itself, a parameter naming it is not enough: browsers send
        // text/plain across sites without asking first
        const type = request.headers
          .get('content-type')
          ?.split(';')[0]
          .trim()
          .toLowerCase()
        if (type !== 'application/json')
          throw new Response('Expected JSON', {status: 400})
        return request.json()
      })

      if (action === HandleAction.User) {
        const user = expectUser()
        expectJson()
        const policy = await user.policy()
        policy.assert(Permission.ManageMembers)
        const operation = params.get('operation')
        if (request.method === 'GET' && operation === 'list') {
          return Response.json(await cnx.listUsers())
        }
        if (request.method === 'POST') {
          const requestUser = parseUser(await body)
          switch (operation) {
            case 'enrich':
              return Response.json(
                await cnx.enrichUser(requireSub(requestUser))
              )
            case 'create':
              return Response.json(await cnx.createUser(requestUser))
            case 'update':
              return Response.json(await cnx.updateUser(requestUser))
            case 'remove':
              await cnx.removeUser(requireEmail(requestUser))
              return new Response(null, {status: 204})
            default:
              throw new HttpError(400, 'Unknown operation')
          }
        }
      }

      // Sign preview token
      if (action === HandleAction.PreviewToken && request.method === 'POST') {
        expectUser()
        expectJson()
        return Response.json(await previews.sign())
      }

      // Resolve
      if (action === HandleAction.Resolve && request.method === 'POST') {
        expectJson()
        const raw = await request.text()
        const scope = getScope(cms.config)
        const query = scope.parse<GraphQuery>(raw)
        if (!query.preview) {
          await periodicSync(
            cnx,
            query.disableSync
              ? Number.POSITIVE_INFINITY
              : (query.syncInterval ?? cms.config.syncInterval)
          )
        } else {
          const preview = await decodePreviewRequest(query.preview)
          if (
            'contentHash' in preview &&
            (await local.sha) !== preview.contentHash
          )
            await syncForRead(
              sync(cnx, `preview at ${preview.contentHash.slice(0, 7)}`)
            )
          query.preview = await applyPreview(local, preview)
        }
        return Response.json((await local.resolve(query)) ?? null)
      }

      // Forms: the answers and uploads the site sends, the submissions
      // editors read. The dev server checks editors and lets the app answer.
      if (isFormRequest(request)) {
        if (forwardForms) {
          const entryId = url.searchParams.get('entryId')
          if (
            entryId &&
            (action === HandleAction.Submissions ||
              action === HandleAction.SubmissionFile)
          ) {
            // The app does not see the editor, nor which languages they
            // may work with, so they need to be allowed in all of them
            const access = await authorize(entryId, editorPermission(request))
            if (access !== 'all')
              throw new HttpError(ErrorCode.Unauthorized, 'Permission denied')
          }
          return await forwardForms(request)
        }
        await periodicSync(cnx, cms.config.syncInterval)
        const response = await handleFormRequest(request, formOptions())
        if (response) return response
      }
      if (action === HandleAction.Mutate && request.method === 'POST') {
        const user = expectUser()
        if (await fromOutdatedDashboard(request, local))
          return Response.json(
            {
              success: false,
              error: new OutdatedDashboardError().message,
              outdated: true
            },
            {status: ErrorCode.Conflict}
          )
        if (forwardMutations && userCtx) {
          const forwarded = await forwardMutations(request.clone(), userCtx)
          if (forwarded) return forwarded
        }
        expectJson()
        const {claims} = user
        // Schedules credit the user who sets them, not who the client names
        const mutations = ((await body) as ReadonlyArray<Mutation>).map(
          mutation => {
            if (mutation.op !== 'schedule') return mutation
            // Only the scheduled task records errors
            const {by: _, error: __, ...rest} = mutation
            return claims.name && claims.email
              ? {...rest, by: {name: claims.name, email: claims.email}}
              : rest
          }
        )
        const sha = await commit(mutations, claims, user.policy)
        return Response.json({sha})
      }

      // Carry out the schedules that are due, eg. called by a cron job
      if (
        action === HandleAction.Schedule &&
        (request.method === 'GET' || request.method === 'POST')
      ) {
        if (!cms.config.enableScheduling)
          throw new HttpError(
            ErrorCode.NotFound,
            'Scheduled publishing is not enabled, see Config.enableScheduling'
          )
        // Only the api key runs it, so the commits go through the remote of
        // the deployment rather than as a signed in user
        if (userCtx && !context.isDev)
          throw new HttpError(
            ErrorCode.Forbidden,
            'Run scheduled publishing with the api key'
          )
        await sync(cnx, 'schedule')
        const ranAt = new Date().toISOString()
        const done = Array<ScheduledChange>()
        const failed = Array<FailedScheduledChange>()
        // Permissions were checked when the schedule was set
        const allowAll = async () => Policy.ALLOW_ALL
        for (const {user, change, mutation} of await dueSchedules(local)) {
          try {
            // Another run or a change to the schedule meanwhile leaves
            // nothing to commit
            const sha = await commit([mutation], user, allowAll, true)
            if (sha) done.push(change)
          } catch (error) {
            const message =
              error instanceof Error ? error.message : String(error)
            console.error('Alinea could not carry out a schedule', error)
            failed.push({...change, error: message})
            // Show editors why on the entry, it is tried again next run
            const {id, locale, action, at} = change
            await commit(
              [{op: 'schedule', id, locale, action, at, error: message}],
              scheduleUser,
              allowAll,
              true
            ).catch(error => {
              console.error('Alinea could not record a failed schedule', error)
            })
          }
        }
        // The dashboard warns when the task has not run for a while
        try {
          await cnx.logScheduleRun?.({ranAt, done, failed})
        } catch (error) {
          console.error('Alinea could not log the scheduled task', error)
        }
        return Response.json(
          {done, failed},
          {status: failed.length > 0 ? 500 : 200}
        )
      }

      if (action === HandleAction.ScheduleStatus && request.method === 'GET') {
        expectUser()
        expectJson()
        if (!cnx.lastScheduleRun)
          return Response.json({logged: false} satisfies ScheduleStatus)
        try {
          const lastRun = await cnx.lastScheduleRun()
          // Only when and how it went: the entries it changed may not be
          // readable by this user
          return Response.json({
            logged: true,
            lastRun: lastRun && {
              ranAt: lastRun.ranAt,
              failed: lastRun.failed.length
            }
          } satisfies ScheduleStatus)
        } catch (error) {
          // A log that can't be read tells nothing about the task
          console.error('Alinea could not read the scheduled task log', error)
          return Response.json({logged: false} satisfies ScheduleStatus)
        }
      }

      /**
       * Commit mutations as a user: on top of the latest content, retrying
       * on top of commits that land meanwhile, and run the commit hooks
       */
      async function commit(
        input: ReadonlyArray<Mutation>,
        user: User,
        createPolicy: () => Promise<Policy>,
        // Scheduled changes can turn out to have nothing left to do
        skipEmpty = false
      ): Promise<string | undefined> {
        let mutations = input
        const formsBefore = await removedForms(mutations)
        await sync(cnx, 'commit')
        const adjusted = await hooks.beforeCommit?.({mutations, user})
        if (adjusted) mutations = adjusted
        const before = hooks.afterCommit
          ? await committedEntries(local, mutations)
          : []
        const attempt = async (retry = 0): Promise<string | undefined> => {
          if (retry > 0) await sync(cnx, 'commit retry')
          // Granted from the content the commit is made on, which can hold
          // entries this server had not synced before, such as a new draft
          const policy = await createPolicy()
          const request = {
            ...(await local.request(mutations, policy)),
            user
          }
          if (skipEmpty && request.changes.length === 0) return undefined
          let sha: string
          try {
            sha = (await cnx.write(request)).sha
          } catch (error) {
            const isConflict =
              error instanceof ShaMismatchError ||
              (error instanceof HttpError && error.code === 409) ||
              (error instanceof Response && error.status === 409)
            if (isConflict && retry < 3) return attempt(retry + 1)
            throw error
          }
          // The commit landed: failing to apply it here must not commit it
          // again, eg. when a read synced a later commit in meanwhile. Catch
          // up with the remote instead, or with its next sync.
          try {
            if (sha === request.intoSha) await local.write(request)
            else sha = await sync(cnx, 'after commit')
          } catch {
            sha = await sync(cnx, 'after commit').catch(() => sha)
          }
          return sha
        }
        const sha = await attempt()
        if (sha === undefined) return undefined
        await removeSubmissionsOf(formsBefore)
        try {
          if (hooks.afterCommit) {
            const entries = await committedEntries(local, mutations)
            await hooks.afterCommit({
              mutations,
              sha,
              user,
              entries,
              removed: removedEntries(before, entries)
            })
          }
        } catch (error) {
          console.error('Alinea afterCommit hook failed', error)
        }
        return sha
      }

      // History
      if (action === HandleAction.History && request.method === 'GET') {
        const user = expectUser()
        expectJson()
        const file = string(url.searchParams.get('file'))
        const revisionId = string.nullable(url.searchParams.get('revisionId'))
        const record = revisionId
          ? await cnx.revisionData(file, revisionId)
          : undefined
        // The remote answers for any file: serve the history of an entry only
        // to users who can read it
        const contentDir = Config.contentDir(cms.config)
        const owners = () => historyEntries(local, contentDir, file, record)
        let entries = await owners()
        // Another instance may have created the entry since this one synced
        if (entries.length === 0) {
          await syncForRead(sync(cnx, 'history of an unknown entry'))
          entries = await owners()
        }
        if (entries.length === 0)
          throw new HttpError(ErrorCode.NotFound, 'Entry not found')
        const policy = await user.policy()
        for (const entry of entries) policy.assert(Permission.Read, entry)
        const result = revisionId ? record : await cnx.revisions(file)
        return Response.json(result ?? null)
      }

      // Share links
      if (action === HandleAction.Share) {
        expectJson()
        if (
          !cnx.findShare ||
          !cnx.storeShare ||
          !cnx.getShare ||
          !cnx.removeShare
        )
          throw new HttpError(
            ErrorCode.NotFound,
            'This backend does not store share links'
          )
        // The site looks up the link a visitor opened with its api key, the
        // dashboard manages the links of entries
        const shareId = params.get('id')
        if (request.method === 'GET' && shareId) {
          const share = await cnx.findShare(shareId)
          if (!share) return Response.json(null)
          await periodicSync(cnx, cms.config.syncInterval)
          const entry = await local.first({
            select: Entry,
            id: share.entryId,
            locale: share.locale,
            status: 'preferDraft'
          })
          const shared: SharedEntry | null = entry ? {share, entry} : null
          return Response.json(shared)
        }
        const user = expectUser()
        const isPost = request.method === 'POST'
        const {entryId, locale} = isPost
          ? ShareBody(await body)
          : {
              entryId: string(params.get('entryId')),
              locale: params.get('locale') || null
            }
        const entry = await local.first({
          select: Entry,
          id: entryId,
          locale,
          status: 'preferDraft'
        })
        if (!entry) throw new HttpError(ErrorCode.NotFound, 'Entry not found')
        const policy = await user.policy()
        if (request.method === 'GET') {
          policy.assert(Permission.Read, entry)
          return Response.json((await cnx.getShare(entryId, locale)) ?? null)
        }
        // Who may edit the entry decides who sees its drafts
        policy.assert(Permission.Update, entry)
        // Sites route only GET and POST to the handler
        if (isPost && params.get('operation') === 'remove') {
          await cnx.removeShare(entryId, locale)
          return Response.json(null)
        }
        if (isPost) {
          const existing = await cnx.getShare(entryId, locale)
          if (existing) return Response.json(existing)
          const share: EntryShare = {
            id: createShareId(),
            entryId,
            locale,
            createdAt: Date.now(),
            createdBy: user.claims.name ?? user.claims.email
          }
          await cnx.storeShare(share)
          return Response.json(share)
        }
        return new Response('Method not allowed', {status: 405})
      }

      // Syncable

      if (action === HandleAction.Tree && request.method === 'GET') {
        expectJson()
        const sha = string(url.searchParams.get('sha'))
        // Ask the remote against this instance's revision: when the remote is
        // there too it answers without sending its tree, often a second or
        // more, and the client is answered from here. A remote that moved on
        // sends its tree. A client already there needs nothing, otherwise the
        // tree is synced here so the blobs the client asks for next are found
        // here too.
        const current = await local.sha
        let source: RemoteSource = cnx
        const start = performance.now()
        try {
          const remoteTree = await cnx.getTreeIfDifferent(current)
          if (!remoteTree)
            return Response.json((await local.getTreeIfDifferent(sha)) ?? null)
          if (remoteTree.sha === sha) return Response.json(null)
          source = sourceFromTree(cnx, current, remoteTree)
        } catch {
          // The sync below warns about an unreachable remote and serves the
          // current content
        }
        // The sync starts from the remote tree fetched above, log its wait
        const remoteMs = Math.round(performance.now() - start)
        const reason = `tree from ${sha.slice(0, 7)}, remote tree ${remoteMs} ms`
        await syncForRead(sync(source, reason))
        const tree = await local.getTreeIfDifferent(sha)
        // Compression is left to the host: some, such as Vercel, drop the
        // content-encoding of a function response and compress it again
        return Response.json(tree ?? null)
      }

      if (action === HandleAction.Sha && request.method === 'GET') {
        expectJson()
        await syncForRead(sync(cnx, 'sha'))
        return Response.json(await local.sha)
      }

      if (action === HandleAction.Blob && request.method === 'POST') {
        const {shas} = object({shas: array(string)})(await body)
        // Clients ask for blobs of a tree an instance answered with: one that
        // has not synced to it yet does so now and keeps them, so the remote
        // is asked for each change once instead of for every client.
        let tree = await local.source.getTree()
        if (!dev && shas.some(sha => !tree.hasSha(sha))) {
          await syncForRead(sync(cnx, 'blobs of a newer tree'))
          tree = await local.source.getTree()
        }
        const fromLocal: Array<string> = []
        const fromRemote: Array<string> = []
        for (const sha of shas) {
          if (tree.hasSha(sha)) fromLocal.push(sha)
          else fromRemote.push(sha)
        }
        async function* blobs() {
          const options = {signal: request.signal}
          if (fromLocal.length > 0)
            yield* local.source.getBlobs(fromLocal, options)
          if (fromRemote.length > 0) yield* cnx.getBlobs(fromRemote, options)
        }
        return new Response(encodeBlobSequence(blobs()), {
          headers: {'content-type': BLOB_SEQUENCE_CONTENT_TYPE}
        })
      }

      // Media
      if (action === HandleAction.Upload) {
        const user = expectUser()
        const policy = await user.policy()
        policy.assert(Permission.Upload)
        const entryId = url.searchParams.get('entryId')
        if (!entryId) {
          expectJson()
          const prepare = PrepareBody(await body)
          if (
            prepare.size !== undefined &&
            (!Number.isSafeInteger(prepare.size) || prepare.size < 0)
          ) {
            throw new HttpError(ErrorCode.BadRequest, 'Invalid upload size')
          }
          assertUploadSize(
            prepare.filename,
            prepare.size,
            cms.config.maxUploadSize
          )
          return Response.json(
            await cnx.prepareUpload(
              prepare.filename,
              prepare.size === undefined
                ? undefined
                : {
                    size: prepare.size
                  }
            )
          )
        }
        const isPost = request.method === 'POST'
        if (isPost && cnx.handleUpload) {
          const contentLength = request.headers.get('content-length')
          assertUploadSize(
            entryId,
            contentLength ? Number(contentLength) : undefined,
            cms.config.maxUploadSize
          )
          const file = await request.blob()
          assertUploadSize(entryId, file.size, cms.config.maxUploadSize)
          await cnx.handleUpload(entryId, file)
          return new Response('OK', {status: 200})
        }
      }

      // Drafts
      if (action === HandleAction.Draft && request.method === 'GET') {
        expectJson()
        const key = string(url.searchParams.get('key')) as DraftKey
        const draft = await cnx.getDraft(key)
        return Response.json(
          draft ? {...draft, draft: base64.stringify(draft.draft)} : null
        )
      }

      if (action === HandleAction.Draft && request.method === 'POST') {
        expectUser()
        expectJson()
        const data = (await body) as DraftTransport
        const draft = {...data, draft: base64.parse(data.draft)}
        return Response.json(await cnx.storeDraft(draft))
      }

      return new Response('Bad Request', {status: 400})
    } catch (error) {
      if (error instanceof Response) return error
      const status = error instanceof HttpError ? error.code : 500
      if (!(error instanceof HttpError)) console.error(error)
      return Response.json(
        {
          success: false,
          error: error instanceof Error ? error.message : String(error),
          conflict: error instanceof EntryConflictError ? error.info : undefined
        },
        {status}
      )
    }
  }
}

const historyResource = {
  id: Entry.id,
  type: Entry.type,
  workspace: Entry.workspace,
  root: Entry.root,
  parents: Entry.parents,
  locale: Entry.locale
}

/** The entries, in every status, whose history a file holds. */
async function historyEntries(
  local: LocalStore,
  contentDir: string,
  file: string,
  record?: EntryRecord
): Promise<Array<Resource>> {
  const filePath = relative(contentDir, file)
  if (filePath.startsWith('../')) return []
  const status = 'all'
  const select = historyResource
  const atFile = await local.find({
    filePath: {in: fileVersions(filePath)},
    status,
    select
  })
  const id = record?._id
  if (atFile.length > 0 || typeof id !== 'string') return atFile
  // A revision can hold the entry under a name it had before
  return local.find({id, status, select})
}

function redirectFile(location: string, cacheControl: string): Response {
  return new Response(null, {
    status: 307,
    headers: {'cache-control': cacheControl, location}
  })
}

function uploadPreviewEntryId(
  previewSource: string,
  handlerUrl: URL
): string | undefined {
  const previewUrl = new URL(previewSource)
  if (
    previewUrl.origin !== handlerUrl.origin ||
    previewUrl.pathname !== handlerUrl.pathname ||
    previewUrl.searchParams.get('action') !== HandleAction.Upload
  )
    return
  return previewUrl.searchParams.get('entryId') ?? undefined
}

function mediaResponse(
  request: Request,
  upstream: Response,
  cacheControl: string
): Response {
  const responseHeaders = new Headers({
    'cache-control':
      upstream.ok || upstream.status === 304 ? cacheControl : 'no-store'
  })
  for (const name of [
    'accept-ranges',
    'content-disposition',
    'content-length',
    'content-range',
    'content-type',
    'etag',
    'last-modified'
  ]) {
    const value = upstream.headers.get(name)
    if (value) responseHeaders.set(name, value)
  }
  return new Response(request.method === 'HEAD' ? null : upstream.body, {
    status: upstream.status,
    headers: responseHeaders
  })
}

function parseUser(input: unknown): UserInput {
  if (!isRecord(input)) throw new HttpError(400, 'Expected user object')
  const {sub, name, email, roles} = input
  if (sub !== undefined && typeof sub !== 'string') {
    throw new HttpError(400, 'Expected user sub')
  }
  if (name !== undefined && typeof name !== 'string') {
    throw new HttpError(400, 'Expected user name')
  }
  if (email !== undefined && typeof email !== 'string') {
    throw new HttpError(400, 'Expected user email')
  }
  if (
    roles !== undefined &&
    (!Array.isArray(roles) || roles.some(role => typeof role !== 'string'))
  ) {
    throw new HttpError(400, 'Expected user roles')
  }
  return {sub, name, email, roles}
}

function requireEmail(user: UserInput): string {
  if (typeof user.email !== 'string') {
    throw new HttpError(400, 'Expected user email')
  }
  return user.email
}

function requireSub(user: UserInput): User {
  if (typeof user.sub !== 'string') {
    throw new HttpError(400, 'Expected user sub')
  }
  return {...user, sub: user.sub}
}
