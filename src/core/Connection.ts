import type {Request, Response} from '@alinea/iso'
import type {FormMessageCode} from '#/field/form/FormMessages.js'
import type {FormDefinition} from '#/field/form/FormDefinition.js'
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
  /** A page of the submissions of a form entry, the latest first */
  submissions(entryId: string, query?: SubmissionQuery): Promise<SubmissionPage>
  updateSubmission(
    entryId: string,
    id: string,
    status: SubmissionStatus
  ): Promise<void>
  deleteSubmission(entryId: string, id: string): Promise<void>
  /**
   * A url that downloads a file of a submission, for editors who can read
   * its form: a signed url of `forms.files`, or an object url of its bytes
   */
  submissionFile(entryId: string, id: string): Promise<string>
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

/** The answers sent for a form, as they are stored */
export interface Submission {
  id: string
  /** The id of the entry holding the form */
  entryId: string
  locale: string | null
  /** The key of the form field in the entry */
  field: string
  /** The answers by the key of their input */
  values: Record<string, unknown>
  /** The form as it was sent, so the answers keep their labels */
  definition: FormDefinition
  /** When it was sent, in seconds */
  createdAt: number
  status: SubmissionStatus
  /** The names of the notification mails that were sent for it */
  notified?: Array<string> | null
  /** The page it was sent from, without its query */
  page?: string | null
}

export type SubmissionStatus = 'new' | 'read' | 'archived'

/** A submission as it is stored, with what it is found by */
export interface StoredSubmission extends Submission {
  /** The answers as lowercase text, which searches look in */
  search: string
  /** The answers of choices as `|key=value|`, which filters look in */
  choices: string
  /** A hash of the visitor who sent it, to limit how often they send */
  visitor: string | null
  /** When it is removed, in seconds, see the retention of its form */
  expiresAt: number | null
  /**
   * The answers to unique inputs as they are compared, by key: a form
   * takes each of them once
   */
  unique?: Record<string, string>
}

/** Which submissions of a form to list */
export interface SubmissionQuery {
  /** Only the submission with this id */
  id?: string
  /** Open is new and read, all includes archived ones */
  status?: 'open' | SubmissionStatus | 'all'
  /** Text the answers contain */
  search?: string
  /** An answer to a choice input, by its key */
  choice?: {key: string; value: string}
  /** Sent in this language */
  locale?: string
  /** Sent in one of these languages, null for a form without languages */
  locales?: Array<string | null>
  /** Sent at or after, in seconds */
  from?: number
  /** Sent before, in seconds */
  until?: number
  offset?: number
  /** At most 500, 50 by default */
  limit?: number
}

export interface SubmissionPage {
  submissions: Array<Submission>
  /** How many submissions match the query, over all pages */
  total: number
}

/** A file a visitor added to a file input, as the answer refers to it */
export interface FormFileRef {
  id: string
  name: string
  size: number
  type: string
}

/** A file of a form kept outside the database, see forms.files */
export interface FormFileKey {
  entryId: string
  id: string
}

/** A file of a form as it is stored */
export interface StoredFormFile extends FormFileRef {
  entryId: string
  /** The key of the file input */
  input: string
  /** The submission it belongs to, null until it is submitted */
  submissionId: string | null
  /** The bytes, unless they are kept in `forms.files` */
  content: Uint8Array | null
  /** A hash of the visitor who uploaded it */
  visitor: string | null
  /** When it was uploaded, in seconds */
  createdAt: number
}

/** Which form a site asks the status of */
export interface FormStatusRequest {
  entryId: string
  locale?: string | null
}

/** Whether a form takes answers, see `cms.forms.status` */
export interface FormStatus {
  open: boolean
  /** Why it does not, to show instead of the form */
  message?: string
}

/** What a site asks for before a visitor uploads a file to a form */
export interface PrepareUploadRequest {
  entryId: string
  locale?: string | null
  /** The key of the file input */
  input: string
  name: string
  size: number
  type: string
  /** Who uploads it, eg. their IP address, see `FormSubmitOptions.visitor` */
  visitor?: string
}

/** Where to upload the file, and the token the submission refers to it by */
export type PrepareUploadResult =
  | {
      ok: true
      url: string
      /** POST to the handler, PUT to the bucket of `forms.files` */
      method: 'POST' | 'PUT'
      /** Headers the browser sends along with the file */
      headers?: Record<string, string>
      token: string
    }
  | {ok: false; message: string}

/** What a site sends to the handler for a visitor's answers */
export interface SubmitRequest {
  /** The id of the entry holding the form */
  entryId: string
  locale?: string | null
  /** The FormData the visitor sent, as its entries */
  data: Array<[string, string]>
  /** Who sent it, eg. their IP address, see `FormSubmitOptions.visitor` */
  visitor?: string
}

/** What the handler answers to a submission */
export type SubmitResult =
  | {
      ok: true
      /** The message to show instead of the form */
      confirmation?: string
      /** The url of the page to go to instead */
      redirect?: string
    }
  | {
      ok: false
      /** What to show on each input, in the language of the form */
      errors?: Record<string, string>
      /** The codes of the errors alinea gives, eg. `tooLong` */
      codes?: Record<string, FormMessageCode>
      message?: string
    }

export interface SubmissionsApi {
  /**
   * Stores a submission unless it repeats a unique answer, and gives the
   * keys of the unique inputs whose answer was sent before
   */
  storeSubmission?(submission: StoredSubmission): Promise<Array<string>>
  /** A page of the submissions of a form, the latest first */
  listSubmissions?(
    entryId: string,
    query?: SubmissionQuery
  ): Promise<SubmissionPage>
  updateSubmission?(
    entryId: string,
    id: string,
    status: SubmissionStatus
  ): Promise<void>
  /**
   * Removes a submission, or all of a form without an id, and gives the
   * files that were kept outside the database to remove
   */
  deleteSubmission?(entryId: string, id?: string): Promise<Array<FormFileKey>>
  /** Notes the names of the mails that were sent for a submission */
  notifiedSubmission?(
    entryId: string,
    id: string,
    notified: Array<string>
  ): Promise<void>
  /**
   * Sets when all submissions of a form expire, a number of seconds after
   * they were sent, or never with null
   */
  retainSubmissions?(entryId: string, seconds: number | null): Promise<void>
  /**
   * Removes the submissions that expired and the uploads that were never
   * submitted, and gives the files that were kept outside the database
   */
  purgeSubmissions?(now: number): Promise<Array<FormFileKey>>
  /**
   * How many submissions or files a form took since a moment, in seconds,
   * and how many of them came from one visitor when their hash is given
   */
  recentActivity?(
    entryId: string,
    since: number,
    kind: 'submissions' | 'files',
    visitor?: string
  ): Promise<{form: number; visitor: number}>
  /** Keeps an uploaded file until it is submitted, or a day at most */
  storeFormFile?(file: StoredFormFile): Promise<void>
  /** The files of a form with these ids, without their content */
  formFiles?(
    entryId: string,
    ids: Array<string>
  ): Promise<Array<Omit<StoredFormFile, 'content'>>>
  /**
   * Attaches uploaded files to a submission unless another one has them,
   * and gives the ids of those that are its own now
   */
  attachFormFiles?(
    entryId: string,
    submissionId: string,
    ids: Array<string>
  ): Promise<Array<string>>
  readFormFile?(
    entryId: string,
    id: string
  ): Promise<StoredFormFile | undefined>
}

export interface Connection
  extends
    CommitApi,
    SyncApi,
    HistoryApi,
    DraftsApi,
    UploadsApi,
    UserApi,
    SubmissionsApi {}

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
