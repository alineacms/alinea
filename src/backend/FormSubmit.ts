import {within} from '#/core/util/Async.js'
import {Config} from '#/core/Config.js'
import type {
  FormFileKey,
  FormFileRef,
  FormStatus,
  Submission,
  SubmissionQuery,
  SubmissionsApi,
  SubmitRequest
} from '#/core/Connection.js'
import {Entry} from '#/core/Entry.js'
import {Field} from '#/core/Field.js'
import type {
  FormMailAttachment,
  FormMailer,
  FormRateLimit,
  FormsOptions
} from '#/core/Forms.js'
import type {Graph} from '#/core/Graph.js'
import {HttpError} from '#/core/HttpError.js'
import {createId} from '#/core/Id.js'
import {encode} from '#/core/util/BufferToBase64.js'
import {sha256} from '#/core/util/ContentHash.js'
import {isRecord} from '#/core/util/Objects.js'
import {href} from '#/dashboard/Href.js'
import {formColumns, submissionIndex} from '#/field/form/FormAnswers.js'
import type {FormDefinition} from '#/field/form/FormDefinition.js'
import {
  type FormMailOut,
  formMails,
  linkedEntries
} from '#/field/form/FormMails.js'
import {
  type FormMessage,
  type FormProblems,
  translate,
  translateErrors
} from '#/field/form/FormMessages.js'
import {formPage, spamReason} from '#/field/form/FormSpam.js'
import {
  type FormResult,
  type FormValues,
  validateSubmission
} from '#/field/form/FormSubmission.js'
import {
  type FormSettings,
  formParts,
  formSettings,
  settingsKey
} from '#/field/form/FormType.js'
import {EntryReference} from '#/picker/entry/EntryReference.js'
import {type FormLocation, fileInputs, loadForm} from './FormLoad.js'
import {resolveFiles} from './FormUploads.js'

const storeMethods = [
  'storeSubmission',
  'listSubmissions',
  'updateSubmission',
  'deleteSubmission',
  'notifiedSubmission',
  'retainSubmissions',
  'purgeSubmissions',
  'recentActivity',
  'storeFormFile',
  'formFiles',
  'attachFormFiles',
  'readFormFile'
] as const

/** The submissions of the backend, which needs a database to keep them */
export function submissionStore(api: SubmissionsApi): Required<SubmissionsApi> {
  const store: Record<string, unknown> = {}
  for (const name of storeMethods) {
    const method = api[name]
    if (!method)
      throw new HttpError(501, 'Configure a database to store submissions')
    store[name] = method.bind(api)
  }
  return store as Required<SubmissionsApi>
}

export function parseSubmissionQuery(body: unknown): SubmissionQuery {
  if (!isRecord(body)) return {}
  const text = (value: unknown) =>
    typeof value === 'string' ? value : undefined
  const number = (value: unknown) =>
    typeof value === 'number' && Number.isFinite(value) ? value : undefined
  const status = text(body.status)
  const choice = isRecord(body.choice) ? body.choice : undefined
  return {
    id: text(body.id),
    status:
      status === 'open' ||
      status === 'new' ||
      status === 'read' ||
      status === 'archived' ||
      status === 'all'
        ? status
        : undefined,
    search: text(body.search),
    choice:
      choice && text(choice.key) && text(choice.value)
        ? {key: String(choice.key), value: String(choice.value)}
        : undefined,
    locale: text(body.locale),
    from: number(body.from),
    until: number(body.until),
    offset: number(body.offset),
    limit: number(body.limit)
  }
}

export function parseSubmitRequest(body: unknown): SubmitRequest {
  if (!isRecord(body) || typeof body.entryId !== 'string')
    throw new HttpError(400, 'Missing the id of the form')
  if (!Array.isArray(body.data)) throw new HttpError(400, 'Missing the answers')
  const data = body.data.filter(
    (pair): pair is [string, string] =>
      Array.isArray(pair) &&
      typeof pair[0] === 'string' &&
      typeof pair[1] === 'string'
  )
  return {
    entryId: body.entryId,
    locale: typeof body.locale === 'string' ? body.locale : null,
    visitor: typeof body.visitor === 'string' ? body.visitor : undefined,
    data
  }
}

/**
 * Checks the answers against the published form and stores them. Bots are
 * told their answers were sent, so they do not try again.
 */
export async function submitForm(
  config: Config,
  graph: Graph,
  api: SubmissionsApi,
  request: SubmitRequest,
  {
    forms = {},
    secret,
    handlerUrl,
    dev
  }: {forms?: FormsOptions; secret: string; handlerUrl?: URL; dev?: boolean}
): Promise<FormResult> {
  const {entry, type, data, key, field, rows, inputs} = await loadForm(
    config,
    graph,
    request
  )
  const store = submissionStore(api)
  const locale = entry.locale ?? null
  const text = translate(locale, forms.messages)
  const settings = formSettings(type, data)
  const parts = formParts(type, data)
  const posted = new FormData()
  for (const [name, value] of request.data) posted.append(name, value)
  const sent = () => afterSending(graph, parts, locale)
  const spam = spamReason(posted)
  if (spam) {
    console.warn(`Form ${request.entryId} taken for spam: ${spam}`)
    // Bots see what people see, so they can not tell they were caught. In
    // development the reason shows, a test that seems to work saves nothing
    if (dev) return {ok: false, message: `Taken for spam: ${spam}`}
    return sent()
  }
  const now = Math.floor(Date.now() / 1000)
  const visitor = await visitorHash(secret, request.visitor)
  const limited = await overLimit(
    store,
    forms,
    request.entryId,
    visitor,
    'submissions'
  )
  if (limited) return {ok: false, message: text(limited)}
  const full = await fullMessage(store, request.entryId, settings)
  if (full) return {ok: false, message: text(full)}
  const files = await resolveFiles(
    store,
    forms.files,
    secret,
    request.entryId,
    fileInputs(inputs),
    posted
  )
  if (!files.ok) return {ok: false, ...translateErrors(files.errors, text)}
  const result = validateSubmission(field, rows, files.data, {
    locale,
    messages: forms.messages
  })
  if (!result.ok) return {ok: false, errors: result.errors, codes: result.codes}
  const submission: Submission = {
    id: createId(),
    entryId: request.entryId,
    locale,
    field: key,
    values: result.values,
    definition: result.definition,
    createdAt: now,
    status: 'new',
    notified: [],
    page: pageOf(posted.get(formPage))
  }
  // Answers to one form are kept one at a time here, so the last place goes
  // to one of the visitors sending at the same time
  const kept = await inTurn(request.entryId, async () => {
    const full = await fullMessage(store, request.entryId, settings)
    if (full) return {full}
    // Submissions sent before expire by the setting as it is now too
    await store.retainSubmissions(request.entryId, settings.keep)
    const repeated = await store.storeSubmission({
      ...submission,
      ...submissionIndex(result.definition, result.values),
      unique: uniqueAnswers(result.definition, result.values),
      visitor,
      expiresAt: settings.keep === null ? null : now + settings.keep
    })
    if (repeated.length > 0) return {repeated}
    // Another server can have taken the place meanwhile: those sent last
    // are refused after all
    if (
      await pastLimit(store, request.entryId, submission.id, settings.limit)
    ) {
      await store.deleteSubmission(request.entryId, submission.id)
      return {full: settings.full || {code: 'closed' as const}}
    }
    return {}
  })
  if (kept.full) return {ok: false, message: text(kept.full)}
  if (kept.repeated) {
    const errors: FormProblems = {}
    for (const key of kept.repeated) errors[key] = {code: 'alreadySent'}
    return {ok: false, ...translateErrors(errors, text)}
  }
  // Files of inputs the rules hid stay behind and are cleaned up later
  const submitted = submittedFiles(result.values)
  const attached = await store.attachFormFiles(
    request.entryId,
    submission.id,
    submitted.map(file => file.id)
  )
  // An upload sent twice at the same time goes to one submission
  if (attached.length < submitted.length) {
    await removeFiles(
      forms,
      await store.deleteSubmission(request.entryId, submission.id)
    )
    return {ok: false, message: text({code: 'uploadAgain'})}
  }
  // Mails go out once the answers are kept, so none is sent for answers
  // that were lost. The answers are kept now: whatever fails from here on
  // is logged, the visitor is told they were sent so they don't send them
  // again.
  try {
    if (settingsKey(type)) {
      // The dashboard is served by the site, at its admin path
      const site = Config.baseUrl(config) ?? handlerUrl
      const dashboard = site && new URL(Config.adminPath(config), site)
      const mails = formMails(
        Field.options(field).inputs,
        rows,
        parts.mails,
        result.values,
        {
          locale,
          link: dashboard
            ? dashboard.href +
              href({
                entryId: request.entryId,
                locale,
                submission: submission.id
              })
            : undefined,
          entries: site
            ? await entryUrls(graph, parts.mails, site, locale)
            : undefined,
          messages: forms.messages
        }
      )
      const attachments = mails.some(out => out.attach)
        ? await readFiles(store, forms, request.entryId, submitted)
        : []
      submission.notified = await sendMails(
        forms.mailer,
        mails.map(out =>
          out.attach && attachments.length > 0
            ? {...out, mail: {...out.mail, attachments}}
            : out
        )
      )
      if (submission.notified.length > 0)
        await store.notifiedSubmission(
          request.entryId,
          submission.id,
          submission.notified
        )
    }
  } catch (error) {
    console.error('Alinea could not send the mails of a form submission', error)
  }
  try {
    await purgeSubmissions(store, forms, now)
  } catch (error) {
    console.error('Alinea could not remove expired form submissions', error)
  }
  if (forms.onSubmit)
    try {
      const title = typeof data.title === 'string' ? data.title : ''
      await forms.onSubmit({submission, title})
    } catch (error) {
      console.error('Alinea forms.onSubmit failed', error)
    }
  return sent().catch(error => {
    console.error(
      'Alinea could not find where a form goes after sending',
      error
    )
    return {ok: true}
  })
}

/** Whether the published form of an entry still takes answers */
export async function formStatus(
  config: Config,
  graph: Graph,
  api: SubmissionsApi,
  location: FormLocation,
  forms: FormsOptions = {}
): Promise<FormStatus> {
  const {entry, type, data} = await loadForm(config, graph, location)
  const full = await fullMessage(
    submissionStore(api),
    location.entryId,
    formSettings(type, data)
  )
  if (!full) return {open: true}
  return {open: false, message: translate(entry.locale, forms.messages)(full)}
}

/**
 * What visitors see once a form took its most submissions, or `over` more
 * than that
 */
async function fullMessage(
  store: Required<SubmissionsApi>,
  entryId: string,
  {limit, full}: FormSettings
): Promise<string | FormMessage | undefined> {
  if (limit === null) return undefined
  // Archived submissions count, deleted ones free their place
  const {total} = await store.listSubmissions(entryId, {
    status: 'all',
    limit: 1
  })
  if (total < limit) return undefined
  return full || {code: 'closed'}
}

const turns = new Map<string, Promise<unknown>>()

/** Runs `task` once the tasks started before it for `key` are done */
function inTurn<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = turns.get(key) ?? Promise.resolve()
  const result = previous.then(task)
  const done = result.then(
    () => {},
    () => {}
  )
  turns.set(key, done)
  void done.then(() => {
    if (turns.get(key) === done) turns.delete(key)
  })
  return result
}

/**
 * Whether a stored submission took a place past the limit: it is one of the
 * latest, by when they were sent, of those over it
 */
async function pastLimit(
  store: Required<SubmissionsApi>,
  entryId: string,
  id: string,
  limit: number | null
): Promise<boolean> {
  if (limit === null) return false
  // Archived submissions count, deleted ones free their place
  const {total} = await store.listSubmissions(entryId, {
    status: 'all',
    limit: 1
  })
  const over = total - limit
  if (over <= 0) return false
  const latest = await store.listSubmissions(entryId, {
    status: 'all',
    limit: over
  })
  return latest.submissions.some(submission => submission.id === id)
}

/**
 * The answers to unique inputs as they are compared, eg. an email address
 * that is on the waiting list. Inputs of repeatable sections are not.
 */
function uniqueAnswers(
  definition: FormDefinition,
  values: FormValues
): Record<string, string> {
  const result: Record<string, string> = {}
  for (const column of formColumns(definition)) {
    if (column.control === 'section' || column.unique !== true) continue
    const value = values[column.key]
    if (value !== undefined)
      result[column.key] = String(value ?? '')
        .trim()
        .toLowerCase()
  }
  return result
}

const hour = 60 * 60

type LimitKind = 'submissions' | 'uploads'

/** What a form takes per hour, and one visitor of it */
const formLimits = {submissions: 500, uploads: 1000}
const visitorLimits = {submissions: 20, uploads: 50}

/**
 * Why a form takes no more submissions or files now: it took as many as it
 * does in an hour, or the visitor sent as many as one may
 */
export async function overLimit(
  store: Required<SubmissionsApi>,
  forms: FormsOptions,
  entryId: string,
  visitor: string | null,
  kind: LimitKind
): Promise<FormMessage | undefined> {
  if (forms.rateLimit === false) return undefined
  const limits: FormRateLimit = forms.rateLimit ?? {}
  const since = Math.floor(Date.now() / 1000) - hour
  const recent = await store.recentActivity(
    entryId,
    since,
    kind === 'submissions' ? 'submissions' : 'files',
    visitor ?? undefined
  )
  const perForm = limits[kind] ?? formLimits[kind]
  if (perForm > 0 && recent.form >= perForm) return {code: 'busy'}
  const perVisitor = limits.perVisitor?.[kind] ?? visitorLimits[kind]
  if (visitor && perVisitor > 0 && recent.visitor >= perVisitor)
    return {code: 'tooOften'}
  return undefined
}

/** A visitor as they are kept: a hash, so their address is not stored */
export async function visitorHash(
  secret: string,
  visitor: string | undefined
): Promise<string | null> {
  if (!visitor) return null
  return (await sha256(`${secret}:${visitor}`)).slice(0, 32)
}

/** Where the answers were sent from, without the query, which may be private */
function pageOf(value: FormDataEntryValue | null): string | null {
  if (typeof value !== 'string' || value.length > 2000) return null
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    return url.origin + url.pathname
  } catch {
    return null
  }
}

/** The key of a file in `forms.files` */
export function fileKey(file: FormFileKey): string {
  return `${file.entryId}/${file.id}`
}

/** Removes files of submissions that were kept in `forms.files` */
export async function removeFiles(
  forms: FormsOptions,
  files: Array<FormFileKey>
): Promise<void> {
  if (!forms.files || files.length === 0) return
  try {
    await forms.files.remove(files.map(fileKey))
  } catch (error) {
    console.error('Alinea could not remove files of submissions', error)
  }
}

const purgeEvery = 10 * 60
let purgedAt = 0

/**
 * Removes expired submissions and uploads that were never submitted, once
 * in a while: lists leave out those that expired meanwhile
 */
export async function purgeSubmissions(
  store: Required<SubmissionsApi>,
  forms: FormsOptions,
  now = Math.floor(Date.now() / 1000)
): Promise<void> {
  if (now - purgedAt < purgeEvery) return
  purgedAt = now
  await removeFiles(forms, await store.purgeSubmissions(now))
}

/** The files in the answers, also in items of repeated sections */
function submittedFiles(value: unknown): Array<FormFileRef> {
  if (Array.isArray(value)) return value.flatMap(submittedFiles)
  if (!isRecord(value)) return []
  if (typeof value.id === 'string' && 'size' in value)
    return [value as unknown as FormFileRef]
  return Object.values(value).flatMap(submittedFiles)
}

/**
 * The files of a submission to attach to mails. A file that can not be read
 * is left out, the mail is sent without it.
 */
async function readFiles(
  store: Required<SubmissionsApi>,
  forms: FormsOptions,
  entryId: string,
  files: Array<FormFileRef>
): Promise<Array<FormMailAttachment>> {
  const read = await Promise.all(
    files.map(async (ref): Promise<Array<FormMailAttachment>> => {
      try {
        const file = await store.readFormFile(entryId, ref.id)
        const content =
          file && (file.content ?? (await forms.files?.read(fileKey(file))))
        if (!content) throw new Error('The file is missing')
        return [
          {
            filename: ref.name,
            content: await encode(content, ''),
            encoding: 'base64',
            ...(ref.type && {contentType: ref.type})
          }
        ]
      } catch (error) {
        console.error(`Alinea could not attach "${ref.name}" to a mail`, error)
        return []
      }
    })
  )
  return read.flat()
}

/** The urls of the entries the bodies of mails link to, by id */
async function entryUrls(
  graph: Graph,
  mails: unknown,
  site: string | URL,
  locale: string | null
): Promise<Record<string, string>> {
  const ids = linkedEntries(mails)
  if (ids.length === 0) return {}
  const linked = await graph.find({
    id: {in: ids},
    status: 'published',
    preferredLocale: locale ?? undefined,
    select: {id: Entry.id, url: Entry.url}
  })
  return Object.fromEntries(
    linked.map(({id, url}) => [id, new URL(url, site).href])
  )
}

/**
 * Sends the mails, returning the names of those that went out. A mail that
 * fails is reported, the answers are stored anyway.
 */
/** How long a mail may take to send, in milliseconds */
const mailTimeout = 15_000

async function sendMails(
  mailer: FormMailer | undefined,
  mails: Array<FormMailOut>
): Promise<Array<string>> {
  if (mails.length === 0) return []
  if (!mailer) {
    console.warn(
      `Alinea could not send ${mails.length} form mail(s): set forms.mailer in createHandler`
    )
    return []
  }
  const sent = await Promise.all(
    mails.map(async ({name, mail}) => {
      try {
        // A mailer that hangs must not hold the answer to the visitor
        await within(Promise.resolve(mailer(mail)), mailTimeout)
        return [name]
      } catch (error) {
        console.error(`Alinea could not send the form mail "${name}"`, error)
        return []
      }
    })
  )
  return sent.flat()
}

/** What a form with `Form.notifications` does after it is sent */
async function afterSending(
  graph: Graph,
  {after, message, page: link}: Record<string, unknown>,
  locale: string | null
): Promise<FormResult> {
  const text = typeof message === 'string' ? message.trim() : ''
  if (after !== 'page')
    return text ? {ok: true, confirmation: text} : {ok: true}
  const page = isRecord(link) ? link[EntryReference.entry] : undefined
  if (typeof page !== 'string') return {ok: true}
  const url = await graph.first({
    id: page,
    select: Entry.url,
    status: 'published',
    preferredLocale: locale ?? undefined
  })
  return url ? {ok: true, redirect: url} : {ok: true}
}
