import type {Request, Response} from '@alinea/iso'
import type {CommitRequest} from './db/CommitRequest.js'
import type {Mutation} from './db/Mutation.js'
import type {Draft, DraftKey} from './Draft.js'
import type {EntryRecord} from './EntryRecord.js'
import type {ScheduleRun, ScheduleStatus} from './EntrySchedule.js'
import type {AnyQueryResult, GraphQuery} from './Graph.js'
import type {GetBlobsOptions} from './source/Source.js'
import type {SharesApi, ShareStore} from './Share.js'
import type {ReadonlyTree} from './source/Tree.js'
import type {User, UserInput} from './User.js'

export interface AuthApi {
  authenticate(request: Request, options: AuthOptions): Promise<Response>
  verify(request: Request): Promise<AuthedContext>
}

export interface AuthOptions {
  authenticated(user: User): Promise<AuthenticatedUser>
}

export interface AuthenticatedUser {
  user: User
  capabilities: BackendCapabilities
}

export interface UserApi {
  enrichUser(user: User): Promise<User>
  listUsers(): Promise<Array<User>>
  createUser(user: UserInput): Promise<User>
  updateUser(request: UserInput): Promise<User>
  removeUser(email: string): Promise<void>
}

export interface BackendCapabilities {
  users: boolean
  /** Entries can be shared with a link to their latest draft */
  shares?: boolean
}

/** Keeps a log of the runs of the scheduled task, see EntrySchedule */
export interface ScheduleLogApi {
  logScheduleRun(run: ScheduleRun): Promise<void>
  /** The last run, if any was logged */
  lastScheduleRun(): Promise<ScheduleRun | undefined>
}

export interface CapabilitiesApi {
  capabilities(): Promise<BackendCapabilities>
}

export interface RemoteConnection
  extends
    Connection,
    AuthApi,
    CapabilitiesApi,
    Partial<ScheduleLogApi>,
    Partial<ShareStore> {}

export interface BrowserConnection extends Connection {
  logout?(): Promise<void>
}

/** A handler seen from the dashboard or an app: it commits by mutating. */
export interface LocalConnection
  extends
    SyncApi,
    HistoryApi,
    DraftsApi,
    UploadsApi,
    UserApi,
    CapabilitiesApi,
    SharesApi {
  mutate(mutations: Array<Mutation>): Promise<{sha: string}>
  previewToken(): Promise<string>
  resolve<Query extends GraphQuery>(
    query: Query
  ): Promise<AnyQueryResult<Query>>
  user(): Promise<User | undefined>
  /** Whether the scheduled task runs, see EntrySchedule */
  scheduleStatus?(): Promise<ScheduleStatus>
  /**
   * Listen for the handler running another config than this connection was
   * built with, as after a deploy. Returns a function that stops listening.
   */
  onOutdated?(listener: () => void): () => void
}

export interface SyncApi {
  getTreeIfDifferent(sha: string): Promise<ReadonlyTree | undefined>
  getBlobs(
    shas: ReadonlyArray<string>,
    options?: GetBlobsOptions
  ): AsyncIterable<[sha: string, blob: Uint8Array]>
}

export interface CommitApi {
  write(request: CommitRequest): Promise<{sha: string}>
}

export interface HistoryApi {
  revisions(file: string): Promise<Array<Revision>>
  revisionData(
    file: string,
    revisionId: string
  ): Promise<EntryRecord | undefined>
}

export interface DraftsApi {
  getDraft(draftKey: DraftKey): Promise<Draft | undefined>
  storeDraft(draft: Draft): Promise<void>
}

export interface UploadsApi {
  prepareUpload(
    file: string,
    metadata?: UploadMetadata
  ): Promise<UploadResponse>
  handleUpload?(entryId: string, file: Blob): Promise<void>
  previewUpload?(entryId: string): Promise<Response>
}

export interface Connection
  extends CommitApi, SyncApi, HistoryApi, DraftsApi, UploadsApi, UserApi {}

export interface RequestContext {
  isDev: boolean
  handlerUrl: URL
  apiKey: string
  /**
   * Origin serving the public files of this build when it is not the
   * configured baseUrl, such as the local server of `next start`
   */
  publicUrl?: URL
  applyAuth?(init?: RequestInit): RequestInit
}

export const developmentKeyHeader = 'x-alinea-dev-key'
/** Marks a mutation an app sends back to the dev server after its hooks ran. */
export const forwardedMutationHeader = 'x-alinea-forwarded'
/**
 * The fingerprint of the config a dashboard was built with, and in responses
 * the one the handler was built with: they differ after a deploy.
 */
export const configFingerprintHeader = 'x-alinea-config'

export interface AuthedContext extends RequestContext {
  user: User
  token: string
}

export interface Revision {
  ref: string
  createdAt: number
  file: string
  user?: {name: string; email: string}
  description?: string
}

export interface UploadDestination {
  entryId: string
  location: string
  previewUrl: string
}

export interface UploadMetadata {
  size: number
}

export interface UploadResponse extends UploadDestination {
  url: string
  method?: string
  /** Extra headers to send with the upload */
  headers?: Record<string, string>
}

/**
 * Adds the development key to an upload to the dev server, which requires it
 * from callers that send no Origin, such as server code (browsers send one)
 */
export function withDevelopmentKey(
  upload: UploadResponse,
  apiKey: string
): UploadResponse {
  if (!new URL(upload.url).search.startsWith('?/upload')) return upload
  return {
    ...upload,
    headers: {...upload.headers, [developmentKeyHeader]: apiKey}
  }
}

export interface DraftTransport {
  entryId: string
  locale: string | null
  commitHash: string
  fileHash: string
  draft: string
}
