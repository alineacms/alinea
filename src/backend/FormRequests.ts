import type {Database} from 'rado'
import * as driver from 'rado/driver'
import {SubmissionStore} from './api/SubmissionStore.js'
import {Config} from '#/core/Config.js'
import type {Submission, SubmissionsApi} from '#/core/Connection.js'
import {Entry} from '#/core/Entry.js'
import type {FormsOptions} from '#/core/Forms.js'
import type {Graph} from '#/core/Graph.js'
import {ErrorCode, HttpError} from '#/core/HttpError.js'
import {Permission} from '#/core/Role.js'
import {translate} from '#/field/form/FormMessages.js'
import {formSettings} from '#/field/form/FormType.js'
import {
  fileKey,
  formStatus,
  parseSubmissionQuery,
  parseSubmitRequest,
  purgeSubmissions,
  removeFiles,
  submissionStore,
  submitForm
} from './FormSubmit.js'
import {
  parsePrepareRequest,
  prepareUpload,
  readBody,
  receiveUpload,
  uploadCors
} from './FormUploads.js'
import {HandleAction} from './HandleAction.js'

/** The type of the body, without its parameters */
function mediaType(request: Request): string | undefined {
  return request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
}

function expectJson(request: Request) {
  // The type itself, a parameter naming it is not enough: browsers send
  // text/plain across sites without asking first
  if (mediaType(request) !== 'application/json')
    throw new HttpError(400, 'Expected JSON')
}

/** The JSON in a parameter, or a 400 for one that is not */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    throw new HttpError(400, 'Invalid query')
  }
}

async function submissionOf(
  store: Required<SubmissionsApi>,
  entryId: string,
  id: string
): Promise<Submission | undefined> {
  const {submissions} = await store.listSubmissions(entryId, {
    id,
    status: 'all',
    limit: 1
  })
  return submissions[0]
}

/** The store of forms.database, when it is set */
export function databaseStore(
  forms: FormsOptions | undefined
): SubmissionStore | undefined {
  const declaration = forms?.database
  if (!declaration) return undefined
  const connect = driver[declaration.driver] as (client: unknown) => Database
  return new SubmissionStore({db: connect(declaration.client)})
}

/** The actions of the handler that are about forms */
export const formActions = new Set<string>([
  HandleAction.Submit,
  HandleAction.FormSend,
  HandleAction.FormTicket,
  HandleAction.FormUpload,
  HandleAction.FormStatus,
  HandleAction.Submissions,
  HandleAction.SubmissionFile
])

/** Whether a request is for one of the actions about forms */
export function isFormRequest(request: Request): boolean {
  const action = new URL(request.url).searchParams.get('action')
  return action !== null && formActions.has(action)
}

/**
 * Whether a form request comes from the browser of a visitor, which needs no
 * credentials: answers, asking to upload a file and the upload itself with
 * the ticket it got
 */
export function isVisitorRequest(request: Request): boolean {
  if (request.method !== 'POST') return false
  const params = new URL(request.url).searchParams
  const action = params.get('action')
  if (action === HandleAction.FormUpload) return params.has('token')
  return action === HandleAction.FormSend || action === HandleAction.FormTicket
}

/**
 * The most a browser posts with its answers or to ask for a ticket. Files
 * are uploaded on their own, answers this long are not typed in.
 */
const maxPosted = 256 * 1024

/**
 * The answers a browser posted as a form. Anyone can post here, so the body
 * is read no further than a form sends.
 */
async function postedAnswers(request: Request): Promise<FormData> {
  if (mediaType(request) !== 'application/x-www-form-urlencoded')
    throw new HttpError(415, 'Expected the answers of a form')
  const tooLong = () => new HttpError(413, 'The answers are too long')
  if (Number(request.headers.get('content-length')) > maxPosted) throw tooLong()
  const body = await readBody(request, maxPosted)
  if (!body) throw tooLong()
  const data = new FormData()
  for (const [key, value] of new URLSearchParams(
    new TextDecoder().decode(body)
  ))
    data.append(key, value)
  return data
}

/** The host of a url, a bare host is taken as https */
function hostOf(url: string | null | undefined): string | undefined {
  if (!url) return undefined
  try {
    return new URL(url.includes('://') ? url : `https://${url}`).host
  } catch {
    return undefined
  }
}

/**
 * Whether a browser posts from a page of the site: that of the handler, the
 * `baseUrl` of the config or one of `forms.origins`. Another site can not
 * use the forms of this one from the browsers of its visitors. Requests not
 * sent by a browser carry no origin; the limits of the forms hold for them.
 */
function fromSite(
  request: Request,
  config: Config,
  forms: FormsOptions,
  handlerUrl: URL
): boolean {
  const origin = request.headers.get('origin')
  if (origin === null) return true
  const host = hostOf(origin)
  if (!host || !origin.includes('://')) return false
  const hosts = [
    new URL(request.url).host,
    request.headers.get('host'),
    hostOf(request.headers.get('x-forwarded-host')?.split(',')[0].trim()),
    handlerUrl.host,
    hostOf(Config.baseUrl(config)),
    ...(forms.origins ?? []).map(hostOf)
  ]
  return hosts.includes(host)
}

/**
 * Headers in which hosts pass the address of the visitor. These hosts set
 * them, a visitor can not send their own.
 */
const addressHeaders = [
  'cf-connecting-ip',
  'x-vercel-forwarded-for',
  'x-nf-client-connection-ip',
  'fly-client-ip'
]

let warnedUnknown = false

/** Who sends, to limit how often one visitor does, see `forms.visitor` */
async function visitorOf(
  request: Request,
  forms: FormsOptions,
  dev: boolean | undefined
): Promise<string | undefined> {
  if (forms.visitor) return (await forms.visitor(request)) ?? undefined
  // Elsewhere a visitor can send these headers themselves, and so picks a
  // limit of their own: as if none was known
  for (const header of addressHeaders) {
    const address = request.headers.get(header)?.split(',')[0].trim()
    if (address) return address
  }
  if (!dev && !warnedUnknown) {
    warnedUnknown = true
    console.warn(
      'Alinea forms do not know who sends answers, so one visitor can send as often as they like: set forms.visitor in createHandler'
    )
  }
  return undefined
}

/** What an editor needs to be allowed for a request about submissions */
export function editorPermission(request: Request): Permission {
  if (request.method !== 'POST') return Permission.Read
  // Deleting is a POST too, so routes only need GET and POST
  return new URL(request.url).searchParams.has('delete')
    ? Permission.Delete
    : Permission.Update
}

/**
 * The languages of a form an editor may work with the submissions of, or
 * all of them
 */
export type FormAccess = 'all' | Array<string | null>

function allows(access: FormAccess, locale: string | null): boolean {
  return access === 'all' || access.includes(locale)
}

/** The answers as a submission takes them, files left out */
function answersOf(data: FormData): Array<[string, string]> {
  const result = Array<[string, string]>()
  for (const [key, value] of data)
    if (typeof value === 'string') result.push([key, value])
  return result
}

function refuse(): never {
  throw new HttpError(ErrorCode.Unauthorized, 'Permission denied')
}

export interface FormRequestOptions {
  config: Config
  /** The content, where the published forms are read from */
  graph: Graph
  /** Where submissions and their files are stored */
  api: SubmissionsApi
  forms: FormsOptions
  /** Signs the tickets of uploads and hashes visitors */
  secret: string
  /** Where browsers upload the files of forms to */
  handlerUrl: URL
  /** Tells why answers were taken for spam instead of hiding it */
  dev?: boolean
  /**
   * Asserts the editor may do this with the form entry and gives the
   * languages they may, for requests of the dashboard. The caller checks
   * the api key of requests of the site.
   */
  authorize(entryId: string, permission: Permission): Promise<FormAccess>
}

/**
 * Answers a request about forms: the answers and uploads of visitors, sent
 * by the site, and the submissions editors read in the dashboard
 */
export async function handleFormRequest(
  request: Request,
  options: FormRequestOptions
): Promise<Response | undefined> {
  const {config, graph, api, forms, secret, handlerUrl, dev, authorize} =
    options
  const url = new URL(request.url)
  const action = url.searchParams.get('action')
  const param = (name: string) => {
    const value = url.searchParams.get(name)
    if (!value) throw new HttpError(400, `Missing ${name}`)
    return value
  }

  // Visitors upload the files of a form from their browser, the signed
  // ticket they got is all it takes
  if (action === HandleAction.FormUpload && url.searchParams.has('token'))
    return receiveUpload(request, api, {forms, secret})

  // Answers and tickets to upload, asked by the browser of a visitor
  if (action === HandleAction.FormSend || action === HandleAction.FormTicket) {
    if (request.method !== 'POST') return undefined
    // Refusals are readable across origins too, so the site logs why
    try {
      return await answerVisitor(request, action, options)
    } catch (error) {
      if (!(error instanceof HttpError)) throw error
      return Response.json(
        {success: false, error: error.message},
        {status: error.code, headers: uploadCors}
      )
    }
  }

  // Answers of a form, sent by the server of the site
  if (action === HandleAction.Submit && request.method === 'POST') {
    const submit = parseSubmitRequest(await request.json())
    return Response.json(
      await submitForm(config, graph, api, submit, {
        forms,
        secret,
        handlerUrl,
        dev
      })
    )
  }

  // Whether a form takes answers, for the server of the site
  if (action === HandleAction.FormStatus && request.method === 'GET')
    return Response.json(
      await formStatus(
        config,
        graph,
        api,
        {
          entryId: param('entryId'),
          locale: url.searchParams.get('locale')
        },
        forms
      )
    )

  // A ticket to upload a file to a form, for the server of the site
  if (action === HandleAction.FormUpload && request.method === 'POST') {
    const prepare = parsePrepareRequest(await request.json())
    return Response.json(
      await prepareUpload(config, graph, api, prepare, {
        forms,
        secret,
        handlerUrl
      })
    )
  }

  // A file of a submission, for editors who can read its form
  if (action === HandleAction.SubmissionFile && request.method === 'GET') {
    const entryId = param('entryId')
    const access = await authorize(entryId, Permission.Read)
    const store = submissionStore(api)
    const file = await store.readFormFile(entryId, param('id'))
    if (!file) throw new HttpError(ErrorCode.NotFound, 'File not found')
    if (access !== 'all') {
      const submission =
        file.submissionId &&
        (await submissionOf(store, entryId, file.submissionId))
      if (!submission || !allows(access, submission.locale)) refuse()
    }
    // Files in a bucket are downloaded from it, a function on a host such
    // as Vercel can not answer with large files
    if (!file.content && forms.files?.downloadUrl)
      return Response.json(
        {url: await forms.files.downloadUrl(fileKey(file), file.name)},
        {headers: {'cache-control': 'private, no-store'}}
      )
    const content = file.content ?? (await forms.files?.read(fileKey(file)))
    if (!content) throw new HttpError(ErrorCode.NotFound, 'File not found')
    return new Response(new Uint8Array(content), {
      headers: {
        'content-type': 'application/octet-stream',
        'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`,
        'x-content-type-options': 'nosniff',
        'cache-control': 'private, no-store'
      }
    })
  }

  // The submissions of a form, for editors who can read its entry
  if (action === HandleAction.Submissions) {
    const entryId = param('entryId')
    const store = submissionStore(api)
    if (request.method === 'GET') {
      const access = await authorize(entryId, Permission.Read)
      // The form keeps its submissions as long as it says now
      const entry = await graph.first({
        id: entryId,
        status: 'preferPublished',
        select: {type: Entry.type, data: Entry.data}
      })
      if (entry)
        await store.retainSubmissions(
          entryId,
          formSettings(config.schema[entry.type], entry.data).keep
        )
      await purgeSubmissions(store, forms)
      const search = url.searchParams.get('query')
      const query = search ? parseSubmissionQuery(parseJson(search)) : {}
      if (query.locale !== undefined && !allows(access, query.locale)) refuse()
      return Response.json(
        await store.listSubmissions(
          entryId,
          access === 'all' ? query : {...query, locales: access}
        )
      )
    }
    const id = param('id')
    // Browsers ask before they send json to another site, a form can not
    expectJson(request)
    const permission = editorPermission(request)
    const access = await authorize(entryId, permission)
    if (access !== 'all') {
      const submission = await submissionOf(store, entryId, id)
      if (submission && !allows(access, submission.locale)) refuse()
    }
    if (request.method === 'POST' && url.searchParams.has('delete')) {
      await removeFiles(forms, await store.deleteSubmission(entryId, id))
      return new Response(null, {status: 204})
    }
    if (request.method === 'POST') {
      const {status} = (await request.json()) as {status?: unknown}
      if (status !== 'new' && status !== 'read' && status !== 'archived')
        throw new HttpError(400, 'Unknown status')
      await store.updateSubmission(entryId, id, status)
      return new Response(null, {status: 204})
    }
  }
  return undefined
}

/** Answers and tickets to upload, asked by the browser of a visitor */
async function answerVisitor(
  request: Request,
  action: HandleAction.FormSend | HandleAction.FormTicket,
  options: FormRequestOptions
): Promise<Response> {
  const {config, graph, api, forms, secret, handlerUrl, dev} = options
  const url = new URL(request.url)
  if (!fromSite(request, config, forms, handlerUrl))
    throw new HttpError(
      403,
      'Answers are taken from pages of this site, see forms.origins'
    )
  const entryId = url.searchParams.get('entryId')
  if (!entryId) throw new HttpError(400, 'Missing entryId')
  const locale = url.searchParams.get('locale')
  const visitor = await visitorOf(request, forms, dev)
  const answer = (body: unknown) => Response.json(body, {headers: uploadCors})
  if (action === HandleAction.FormTicket) {
    const posted = await postedAnswers(request)
    const size = Number(posted.get('size'))
    return answer(
      await prepareUpload(
        config,
        graph,
        api,
        parsePrepareRequest({
          entryId,
          locale,
          visitor,
          input: posted.get('input'),
          name: posted.get('name'),
          size: Number.isFinite(size) ? size : undefined,
          type: posted.get('type')
        }),
        {forms, secret, handlerUrl}
      )
    )
  }
  const data = await postedAnswers(request)
  const event = {request, entryId, locale, data}
  if (forms.verify && !(await forms.verify(event)))
    return answer({
      ok: false,
      message: translate(locale, forms.messages)({code: 'notVerified'})
    })
  await forms.prepare?.(event)
  return answer(
    await submitForm(
      config,
      graph,
      api,
      {entryId, locale, visitor, data: answersOf(data)},
      {forms, secret, handlerUrl, dev}
    )
  )
}
