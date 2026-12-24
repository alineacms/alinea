import {HandleAction} from '#/backend/HandleAction.js'
import {type AuthResult, AuthResultType} from '#/cloud/AuthResult.js'
import {AbortController, fetch, Headers, type Response} from '@alinea/iso'
import {
  BLOB_SEQUENCE_CONTENT_TYPE,
  decodeBlobSequence
} from './BlobTransport.js'
import type {Config} from './Config.js'
import {
  type BackendCapabilities,
  configFingerprintHeader,
  type DraftTransport,
  type FormStatus,
  type FormStatusRequest,
  type LocalConnection,
  type PrepareUploadRequest,
  type PrepareUploadResult,
  type Revision,
  type SubmissionPage,
  type SubmissionQuery,
  type SubmissionStatus,
  type SubmitRequest,
  type SubmitResult,
  type UploadMetadata,
  type UploadResponse
} from './Connection.js'
import {
  EntryConflictError,
  type EntryConflictErrorInfo
} from './db/EntryConflictError.js'
import type {Mutation} from './db/Mutation.js'
import type {Draft, DraftKey} from './Draft.js'
import type {EntryRecord} from './EntryRecord.js'
import type {ScheduleStatus} from './EntrySchedule.js'
import type {AnyQueryResult, GraphQuery} from './Graph.js'
import {HttpError} from './HttpError.js'
import {OutdatedDashboardError} from './OutdatedDashboardError.js'
import {getScope} from './Scope.js'
import type {EntryShare, SharedEntry} from './Share.js'
import {ReadonlyTree, type Tree} from './source/Tree.js'
import type {GetBlobsOptions} from './source/Source.js'
import type {User, UserInput} from './User.js'
import {base64} from './util/Encoding.js'
import {isRecord} from './util/Objects.js'

export type AuthenticateRequest = (
  request?: RequestInit
) => RequestInit | undefined

export interface ClientOptions {
  config: Config
  url: string
  applyAuth?: AuthenticateRequest
  unauthorized?: () => void
  /**
   * The fingerprint of the config this client was built with. The handler
   * refuses mutations from another config and `onOutdated` listeners hear of
   * it, see `configFingerprintHeader`.
   */
  configFingerprint?: string
}

// Reads give up when the handler does not respond in time, so a hung handler
// fails a sync instead of holding it, and everything queued behind it. Only
// the response has to arrive in time: a large blob download takes as long as
// it needs. The handler answers reads within its own sync wait, while
// mutations and uploads may take as long as they need.
const readTimeouts = new Map<HandleAction, number>([
  [HandleAction.Tree, 60_000],
  [HandleAction.Sha, 60_000],
  [HandleAction.Blob, 60_000],
  [HandleAction.Resolve, 60_000],
  // A page waits for the status of its form while it renders
  [HandleAction.FormStatus, 10_000]
])

interface OutdatedState {
  outdated: boolean
  listeners: Set<() => void>
}

export class Client implements LocalConnection {
  #options: ClientOptions
  #outdated: OutdatedState
  constructor(options: ClientOptions, outdated?: OutdatedState) {
    this.#options = options
    this.#outdated = outdated ?? {outdated: false, listeners: new Set()}
  }

  /**
   * Listen for the handler answering with another config than this client's,
   * as after a deploy. Returns a function that stops listening.
   */
  onOutdated(listener: () => void): () => void {
    const state = this.#outdated
    state.listeners.add(listener)
    if (state.outdated) listener()
    return () => {
      state.listeners.delete(listener)
    }
  }

  /** Note a response of a handler built with another config. */
  #checkConfig(res: Response): void {
    const own = this.#options.configFingerprint
    const theirs = res.headers.get(configFingerprintHeader)
    if (own && theirs && own !== theirs) this.#markOutdated()
  }

  #markOutdated(): void {
    const state = this.#outdated
    if (state.outdated) return
    state.outdated = true
    for (const listener of state.listeners) listener()
  }

  authStatus(): Promise<AuthResult> {
    return this.#requestJson({
      action: HandleAction.Auth,
      auth: 'status'
    }).then<AuthResult>(this.#failOnHttpError)
  }

  logout = async (): Promise<void> => {
    const endSession = this.#options.unauthorized
    await this.#request({
      action: HandleAction.Auth,
      auth: 'logout'
    })
      .then(res => this.#failOnHttpError(res, false))
      .then(endSession)
  }

  capabilities(): Promise<BackendCapabilities> {
    return this.#requestJson({
      action: HandleAction.Capabilities
    }).then<BackendCapabilities>(this.#failOnHttpError)
  }

  previewToken(): Promise<string> {
    return this.#requestJson(
      {action: HandleAction.PreviewToken},
      {
        method: 'POST'
      }
    ).then<string>(this.#failOnHttpError)
  }

  prepareUpload(
    file: string,
    metadata?: UploadMetadata
  ): Promise<UploadResponse> {
    return this.#requestJson(
      {action: HandleAction.Upload},
      {
        method: 'POST',
        body: JSON.stringify({filename: file, ...metadata})
      }
    ).then<UploadResponse>(this.#failOnHttpError)
  }

  user(): Promise<User | undefined> {
    return this.#requestJson({action: HandleAction.User})
      .then<User | null>(this.#failOnHttpError)
      .then(user => user ?? undefined)
  }

  enrichUser(user: UserInput): Promise<User> {
    return this.#requestJson(
      {action: HandleAction.User, operation: 'enrich'},
      {
        method: 'POST',
        body: JSON.stringify(user)
      }
    ).then<User>(this.#failOnHttpError)
  }

  listUsers(): Promise<Array<User>> {
    return this.#requestJson({
      action: HandleAction.User,
      operation: 'list'
    }).then<Array<User>>(this.#failOnHttpError)
  }

  createUser(user: UserInput): Promise<User> {
    return this.#requestJson(
      {action: HandleAction.User, operation: 'create'},
      {
        method: 'POST',
        body: JSON.stringify(user)
      }
    ).then<User>(this.#failOnHttpError)
  }

  updateUser(user: UserInput): Promise<User> {
    return this.#requestJson(
      {action: HandleAction.User, operation: 'update'},
      {
        method: 'POST',
        body: JSON.stringify(user)
      }
    ).then<User>(this.#failOnHttpError)
  }

  removeUser(email: string): Promise<void> {
    return this.#requestJson(
      {action: HandleAction.User, operation: 'remove'},
      {
        method: 'POST',
        body: JSON.stringify({email})
      }
    ).then<void>(res => this.#failOnHttpError(res, false))
  }

  resolve<Query extends GraphQuery>(
    query: Query
  ): Promise<AnyQueryResult<Query>> {
    const scope = getScope(this.#options.config)
    const body = scope.stringify(query)
    return this.#requestJson(
      {action: HandleAction.Resolve},
      {method: 'POST', body}
    ).then<AnyQueryResult<Query>>(this.#failOnHttpError)
  }

  mutate(mutations: Array<Mutation>): Promise<{sha: string}> {
    return this.#requestJson(
      {action: HandleAction.Mutate},
      {method: 'POST', body: JSON.stringify(mutations)}
    ).then<{sha: string}>(this.#failOnHttpError)
  }

  submit(request: SubmitRequest): Promise<SubmitResult> {
    return this.#requestJson(
      {action: HandleAction.Submit},
      {method: 'POST', body: JSON.stringify(request)}
    ).then<SubmitResult>(this.#failOnHttpError)
  }

  authenticate(applyAuth: AuthenticateRequest, unauthorized: () => void) {
    return new Client(
      {...this.#options, applyAuth, unauthorized},
      this.#outdated
    )
  }

  scheduleStatus(): Promise<ScheduleStatus> {
    return this.#requestJson({
      action: HandleAction.ScheduleStatus
    }).then<ScheduleStatus>(this.#failOnHttpError)
  }

  // History
  // Forms
  submissions(
    entryId: string,
    query: SubmissionQuery = {}
  ): Promise<SubmissionPage> {
    return this.#requestJson({
      action: HandleAction.Submissions,
      entryId,
      query: JSON.stringify(query)
    }).then<SubmissionPage>(this.#failOnHttpError)
  }

  async updateSubmission(
    entryId: string,
    id: string,
    status: SubmissionStatus
  ): Promise<void> {
    await this.#requestJson(
      {action: HandleAction.Submissions, entryId, id},
      {method: 'POST', body: JSON.stringify({status})}
    ).then(res => this.#failOnHttpError(res, false))
  }

  async deleteSubmission(entryId: string, id: string): Promise<void> {
    // A POST, so the route of the handler needs no DELETE
    await this.#requestJson(
      {action: HandleAction.Submissions, entryId, id, delete: 'true'},
      {method: 'POST', body: '{}'}
    ).then(res => this.#failOnHttpError(res, false))
  }

  async submissionFile(entryId: string, id: string): Promise<string> {
    const response = await this.#request({
      action: HandleAction.SubmissionFile,
      entryId,
      id
    })
    if (!response.ok) throw new Error(`Could not download the file`)
    const type = response.headers.get('content-type') ?? ''
    if (type.startsWith('application/json')) {
      const {url} = (await response.json()) as {url: string}
      return url
    }
    return URL.createObjectURL(await response.blob())
  }

  formStatus(location: FormStatusRequest): Promise<FormStatus> {
    return this.#requestJson({
      action: HandleAction.FormStatus,
      entryId: location.entryId,
      ...(location.locale && {locale: location.locale})
    }).then<FormStatus>(this.#failOnHttpError)
  }

  prepareFormUpload(
    request: PrepareUploadRequest
  ): Promise<PrepareUploadResult> {
    return this.#requestJson(
      {action: HandleAction.FormUpload},
      {method: 'POST', body: JSON.stringify(request)}
    ).then<PrepareUploadResult>(this.#failOnHttpError)
  }

  revisions(file: string): Promise<Array<Revision>> {
    return this.#requestJson({action: HandleAction.History, file}).then<
      Array<Revision>
    >(this.#failOnHttpError)
  }

  revisionData(
    file: string,
    revisionId: string
  ): Promise<EntryRecord | undefined> {
    return this.#requestJson({
      action: HandleAction.History,
      file,
      revisionId
    })
      .then<EntryRecord>(this.#failOnHttpError)
      .then(res => res ?? undefined)
  }

  // Source

  getTreeIfDifferent(sha: string): Promise<ReadonlyTree | undefined> {
    return this.#requestJson({
      action: HandleAction.Tree,
      sha
    })
      .then<Tree | null>(this.#failOnHttpError)
      .then(tree => (tree ? new ReadonlyTree(tree) : undefined))
  }

  getSha(): Promise<string> {
    return this.#requestJson({action: HandleAction.Sha}).then<string>(
      this.#failOnHttpError
    )
  }

  async *getBlobs(
    shas: ReadonlyArray<string>,
    options: GetBlobsOptions = {}
  ): AsyncGenerator<[sha: string, blob: Uint8Array]> {
    if (shas.length === 0) return
    const response = await this.#request(
      {action: HandleAction.Blob},
      {
        method: 'POST',
        body: JSON.stringify({shas}),
        signal: options.signal,
        headers: {
          'content-type': 'application/json',
          accept: BLOB_SEQUENCE_CONTENT_TYPE
        }
      }
    ).then(response => this.#failOnHttpError<Response>(response, false))
    const contentType = response.headers.get('content-type')
    if (!contentType?.includes(BLOB_SEQUENCE_CONTENT_TYPE))
      throw new Error(
        `Expected ${BLOB_SEQUENCE_CONTENT_TYPE}, got ${contentType}`
      )
    if (!response.body) throw new Error('Missing blob response body')
    yield* decodeBlobSequence(response.body, options)
  }

  // Drafts

  getDraft(key: DraftKey): Promise<Draft | undefined> {
    return this.#requestJson({action: HandleAction.Draft, key})
      .then<DraftTransport | null>(this.#failOnHttpError)
      .then(draft =>
        draft ? {...draft, draft: base64.parse(draft.draft)} : undefined
      )
  }

  storeDraft(draft: Draft): Promise<void> {
    return this.#requestJson(
      {action: HandleAction.Draft},
      {
        method: 'POST',
        body: JSON.stringify({...draft, draft: base64.stringify(draft.draft)})
      }
    ).then<void>(res => this.#failOnHttpError(res, false))
  }

  // Share links

  getShare(
    entryId: string,
    locale: string | null
  ): Promise<EntryShare | undefined> {
    return this.#requestJson({
      action: HandleAction.Share,
      entryId,
      locale: locale ?? ''
    })
      .then<EntryShare | null>(this.#failOnHttpError)
      .then(share => share ?? undefined)
  }

  /** The entry a share link shows, asked with the api key of the site */
  sharedEntry(id: string): Promise<SharedEntry | undefined> {
    return this.#requestJson({action: HandleAction.Share, id})
      .then<SharedEntry | null>(this.#failOnHttpError)
      .then(shared => shared ?? undefined)
  }

  createShare(entryId: string, locale: string | null): Promise<EntryShare> {
    return this.#requestJson(
      {action: HandleAction.Share},
      {method: 'POST', body: JSON.stringify({entryId, locale})}
    ).then<EntryShare>(this.#failOnHttpError)
  }

  removeShare(entryId: string, locale: string | null): Promise<void> {
    return this.#requestJson(
      {action: HandleAction.Share, operation: 'remove'},
      {method: 'POST', body: JSON.stringify({entryId, locale})}
    ).then<void>(res => this.#failOnHttpError(res, false))
  }

  #request(
    params: {action: HandleAction; [key: string]: string},
    init: RequestInit = {},
    retry = false
  ): Promise<Response> {
    const {
      url,
      applyAuth = v => v,
      unauthorized,
      configFingerprint
    } = this.#options
    const controller = new AbortController()
    const signal = controller.signal
    const location = `${url}?${new URLSearchParams(params).toString()}`
    const timeout = readTimeouts.get(params.action)
    const timer = timeout
      ? setTimeout(() => {
          const seconds = timeout / 1000
          controller.abort(new Error(`No response within ${seconds}s`))
        }, timeout)
      : undefined
    const headers = new Headers(init.headers)
    if (configFingerprint)
      headers.set(configFingerprintHeader, configFingerprint)
    const promise = fetch(location, {
      ...applyAuth({...init, headers}),
      signal
    })
      .finally(() => clearTimeout(timer))
      .catch(err => {
        throw new HttpError(
          500,
          `${err} @ ${init?.method || 'GET'} action ${params.action}`
        )
      })
      .then(async res => {
        this.#checkConfig(res)
        if (res.ok) return res
        const isJson = res.headers
          .get('content-type')
          ?.includes('application/json')
        let errorMessage: string
        if (isJson) {
          const body: unknown = await res.json()
          if (
            res.status === 401 &&
            isRecord(body) &&
            body.type === AuthResultType.NeedsRefresh
          ) {
            // We'll attempt a single retry if the access token is refreshed
            if (!retry) return this.#request(params, init, true)
          }
          // The handler refused a change of this outdated dashboard
          if (isRecord(body) && body.outdated === true) {
            this.#markOutdated()
            throw new OutdatedDashboardError()
          }
          if (res.status === 409 && isRecord(body) && isRecord(body.conflict))
            throw new EntryConflictError(
              body.conflict as unknown as EntryConflictErrorInfo
            )
          if (isRecord(body) && typeof body.error === 'string')
            errorMessage = body.error
          else errorMessage = JSON.stringify(body, null, 2)
        } else if (res.headers.get('content-type')?.includes('text/html')) {
          // A page from in front of the handler, eg. a basic auth prompt
          errorMessage = blockedMessage(url, res)
        } else {
          errorMessage = await res.text()
        }
        errorMessage = errorMessage.replace(/\s+/g, ' ').slice(0, 1024)
        if (res.status === 401) unauthorized?.()
        throw new HttpError(
          res.status,
          `${errorMessage} @ ${init?.method || 'GET'} action ${params.action}`
        )
      })
    const cancel = () => controller.abort()
    function cancelify<T>(promise: Promise<T>) {
      const t = promise.then.bind(promise)
      const c = promise.catch.bind(promise)
      return Object.assign(promise, {
        cancel,
        then: (...args: any[]) => cancelify(t(...args)),
        catch: (...args: any[]) => cancelify(c(...args))
      })
    }
    return cancelify(promise)
  }

  #requestJson<Params extends {action: HandleAction}>(
    params: Params,
    init?: RequestInit
  ) {
    return this.#request(params, {
      ...init,
      headers: {
        ...init?.headers,
        'content-type': 'application/json',
        accept: 'application/json'
      }
    })
  }

  async #failOnHttpError<T = Response>(
    res: Response,
    expectJson = true
  ): Promise<T> {
    if (res.ok) return (expectJson ? res.json() : res) as T
    const text = await res.text()
    throw new HttpError(res.status, text || res.statusText)
  }
}

function blockedMessage(url: string, res: Response): string {
  const status = `${res.status} ${res.statusText}`.trim()
  const reason =
    res.status === 401 || res.status === 403
      ? ': is the site behind a password, eg. basic auth?'
      : ''
  return `${url} answered ${status} with a page instead of Alinea${reason}`
}
