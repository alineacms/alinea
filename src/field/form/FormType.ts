import {type PageTabsConfig, asDocument, pageTabs} from '#/core/Document.js'
import {track} from '#/core/Tracker.js'
import {
  type FieldsDefinition,
  type TabFields,
  Type,
  type TypeConfig,
  type
} from '#/core/Type.js'
import {entries, isRecord, values} from '#/core/util/Objects.js'
import {viewKeys} from '#/dashboard/ViewKeys.js'
import {
  IcOutlineTableRows,
  IcRoundCallSplit,
  IcRoundEdit,
  IcRoundEmail,
  IcRoundRule,
  IcRoundSend
} from '#/dashboard/icons.js'
import {check} from '#/field/check.js'
import type {MetadataField} from '#/field/metadata.js'
import {entry} from '#/field/link/EntryLink.js'
import {number} from '#/field/number.js'
import {object} from '#/field/object.js'
import type {ObjectField} from '#/field/object/ObjectField.js'
import {path} from '#/field/path.js'
import {richText} from '#/field/richtext.js'
import {select} from '#/field/select.js'
import type {SelectField} from '#/field/select/SelectField.js'
import {tab, tabs} from '#/field/tabs.js'
import {text} from '#/field/text.js'
import {type FormField, condition, form} from './FormField.js'
import {Field, type FieldOptions} from '#/core/Field.js'
import type {ListRow} from '#/core/ListRow.js'
import type {Schema} from '#/core/Schema.js'
import type {TextDoc} from '#/core/TextDoc.js'
import {ListField} from '#/core/field/ListField.js'
import type {FieldGetter} from '#/core/Tracker.js'
import {formColumns} from './FormAnswers.js'
import {formDefinition} from './FormDefinition.js'
import type {Input} from './FormInput.js'
import type {FormCondition} from './FormConditions.js'
import {answerKeys, mailProblem, mailTextProblem} from './FormMails.js'
import {readingOrder} from './FormRules.js'
import {languageText, mailTexts, shareRows} from './FormShare.js'

export interface FormTypeConfig<
  Inputs extends Record<string, Input>,
  Fields extends FieldsDefinition,
  Tabs extends Record<string, Type> = {},
  Seo extends FieldsDefinition | undefined = undefined,
  Details extends FieldsDefinition | undefined = undefined
>
  extends
    Omit<TypeConfig<Fields>, 'fields' | 'tabs'>,
    PageTabsConfig<Seo, Details> {
  /** The inputs editors can add, eg. `{...Form.defaults, rating: Rating}` */
  inputs: Inputs
  /** Fields of the form entry next to its inputs, eg. an intro */
  fields?: Fields
  /** Tabs after the Form tab, eg. blocks shown below the form on its page */
  tabs?: Tabs
  /**
   * Every language of the form asks the same: its inputs, keys, settings,
   * rules and mails are shared, each language has its own texts
   */
  shared?: boolean
}

/** The fields of the Notifications tab of a form */
export interface FormSettingsFields {
  mails: FormMailList
  after: SelectField<'message' | 'page', 'message' | 'page'>
  message: ReturnType<typeof text>
  page: ReturnType<typeof entry>
  keep: ReturnType<typeof keepFor>
  limit: ReturnType<typeof limitFields>['limit']
  full: ReturnType<typeof limitFields>['full']
}

/** The settings of a form, under one key so they don't take the keys of a type */
export type FormSettingsField = ObjectField<FormSettingsFields> &
  FormSettingsFields

/** The fields of the Notifications tab of a form */
export interface FormNotificationFields {
  formSettings: FormSettingsField
}

/** The fields every form entry has, next to the fields of its type */
export interface FormTypeFields<
  Type extends string
> extends FormNotificationFields {
  title: ReturnType<typeof text>
  path: ReturnType<typeof path>
  /** The form editors build, which a query gives as a `QueriedForm` */
  form: FormField<Type>
}

/** The metadata of a form that is a page, made with `seo` or `details` */
export type FormPageFields<Seo, Details> = [Seo | Details] extends [undefined]
  ? {}
  : {metadata: MetadataField} & NonNullable<Seo> & NonNullable<Details>

/** A notification mail as it is stored */
export interface FormMailRow extends ListRow {
  _type: 'mail'
  name: string
  to: 'address' | 'input' | null
  address: string
  cc: string
  /** The id of the email input whose answer it is sent to */
  input: string | null
  replyTo: string | null
  sendWhen: FormCondition | null
  subject: string
  /** Rich text, or the plain text of a mail made before it was */
  body: TextDoc | string
  /** Sent with the files of the submission */
  attach: boolean
}

export type FormMailList = ListField<
  FormMailRow,
  FormMailRow,
  FieldOptions<Array<FormMailRow>> & {schema: Schema}
>

/** The notification mails of a form, sent when it is submitted */
function mailList(inputsField: FormField, shared?: boolean): FormMailList {
  const inputs = Field.options(inputsField).inputs
  const emailInputs = (get: FieldGetter) => {
    const result: Record<string, string> = {}
    // Inputs of repeatable sections have an address per item
    for (const item of formColumns(formDefinition(inputs, get(inputsField))))
      if (item.control !== 'section' && item.attributes.type === 'email')
        result[item.id] = item.label
    return result
  }
  const to = select('Send to', {
    options: {address: 'An address', input: 'An input of the form'},
    initialValue: 'address'
  })
  const Mail = type('Mail', {
    icon: IcRoundEmail,
    fields: {},
    tabs: {
      recipient: tab('Recipient', {
        fields: {
          name: text('Name', {
            required: true,
            help: 'For editors, eg. IT helpdesk'
          }),
          to,
          address: track.options(
            text('Address', {help: 'Separate several addresses with commas'}),
            get => ({
              hidden: get(to) === 'input',
              required: get(to) !== 'input'
            })
          ),
          cc: text('CC', {
            help: 'Also sent to these addresses, separated with commas'
          }),
          input: track.options(select('Input', {options: {}}), get => ({
            options: emailInputs(get),
            hidden: get(to) !== 'input',
            required: get(to) === 'input'
          })),
          replyTo: track.options(
            select('Reply to', {
              options: {},
              help: 'Answering the mail writes to the address in this input'
            }),
            get => ({options: emailInputs(get)})
          )
        }
      }),
      when: tab('Send when', {
        icon: IcRoundCallSplit,
        fields: {sendWhen: condition('Send this mail', 'send')}
      }),
      message: tab('Message', {
        fields: {
          subject: languageText(text('Subject', {required: true})),
          body: languageText(
            richText('Body', {
              required: true,
              help: 'Insert an answer with {{key}}, eg. {{name}}, every answer with {{all answers}} and a link to the submission with {{submission link}}'
            })
          ),
          attach: check('Attach uploaded files', {
            description: 'Send the files of the submission with the mail',
            help: 'For recipients without access to the dashboard'
          })
        }
      })
    }
  })
  const list = track.options(
    new ListField<
      FormMailRow,
      FormMailRow,
      FieldOptions<Array<FormMailRow>> & {schema: Schema}
    >(
      {mail: Mail},
      {
        options: {
          label: 'Mails',
          schema: {mail: Mail},
          initialValue: [],
          shared
        },
        view: viewKeys.FormMailsInput,
        ...(shared && {
          share: (source: Array<FormMailRow>, target?: Array<FormMailRow>) =>
            shareRows(
              source,
              target,
              () => mailTexts,
              (_, __, value) => value
            ) as Array<FormMailRow>
        })
      }
    ),
    get => {
      const rows = get(inputsField)
      const order = readingOrder(inputs, rows)
      const byId = new Map(order.map(entry => [entry.row._id, entry]))
      const keys = answerKeys(inputs, rows, order)
      return {
        validate: (mails: Array<FormMailRow>) => {
          for (const mail of mails) {
            const problem =
              mailProblem(mail, byId) ?? mailTextProblem(mail, keys)
            if (problem) return problem
          }
          return undefined
        }
      }
    }
  )
  return list
}

/**
 * A tab with the submissions of a form, eg.
 * `tabs(tab('Content', {fields: {form}}), Form.submissions(form))`
 */
export function submissionsTab(
  form: FormField,
  label = 'Submissions'
): Type<{}> {
  return tab(label, {
    icon: IcOutlineTableRows,
    view: viewKeys.FormSubmissions
  })
}

/**
 * A tab with the mails a form sends, what visitors see after sending and how
 * long submissions are kept, eg.
 * `tabs(tab('Content', {fields: {form}}), Form.notifications(form))`
 */
export function notificationsTab(
  form: FormField,
  label = 'Notifications'
): Type<FormNotificationFields> {
  const after = select('After sending', {
    options: {message: 'Show a message', page: 'Go to a page'},
    initialValue: 'message'
  })
  const message = text('Message', {
    multiline: true,
    help: 'Shown to the visitor instead of the form'
  })
  const page = entry('Page', {help: 'Where the visitor goes after sending'})
  track.options(message, get => ({hidden: get(after) === 'page'}))
  track.options(page, get => ({hidden: get(after) !== 'page'}))
  const settings = object('Settings', {
    inline: true,
    fields: {
      mails: mailList(form, Field.options(form).shared),
      after,
      message,
      page,
      keep: keepFor(),
      ...limitFields()
    }
  })
  settingsFields.add(settings)
  return tab(label, {
    icon: IcRoundSend,
    fields: {formSettings: settings}
  })
}

type FormPart = keyof FormSettingsFields

// The settings are found by the field they are, under any key
const settingsFields = new WeakSet<object>()

/** The key the settings of a form are stored under in entries of a type */
export function settingsKey(type: Type | undefined): string | undefined {
  if (!type) return undefined
  for (const [key, field] of entries(Type.fields(type)))
    if (settingsFields.has(field)) return key
  return undefined
}

/** The parts of a form in the data of an entry, by what they are */
export function formParts(
  type: Type | undefined,
  data: Record<string, unknown>
): Partial<Record<FormPart, unknown>> {
  const key = settingsKey(type)
  const settings = key ? data[key] : undefined
  return isRecord(settings) ? settings : {}
}

export interface FormSettings {
  /** How long submissions are kept, in seconds, or null until deleted */
  keep: number | null
  /** The most submissions the form takes, or null for any number */
  limit: number | null
  /** What visitors see once it took its most */
  full: string
}

const day = 24 * 60 * 60

/** The settings of a form entry, read from its `Form.notifications` */
export function formSettings(
  type: Type | undefined,
  data: Record<string, unknown>
): FormSettings {
  const found = formParts(type, data)
  const days = Number(found.keep)
  const limit = Number(found.limit)
  return {
    keep: days > 0 ? days * day : null,
    limit: Number.isInteger(limit) && limit > 0 ? limit : null,
    full: typeof found.full === 'string' ? found.full.trim() : ''
  }
}

/** How long submissions are kept, in days, for the privacy of visitors */
function keepFor() {
  return select('Keep submissions', {
    options: {
      '30': 'For 30 days',
      '90': 'For 90 days',
      '365': 'For a year',
      '730': 'For two years'
    },
    placeholder: 'Until they are deleted',
    help: 'Older submissions and their files are removed',
    // The submissions of every language are kept alike
    shared: true
  })
}

/**
 * How many submissions a form takes, eg. the places on a waiting list, and
 * what visitors see once it is full
 */
function limitFields() {
  const limit = number('Maximum submissions', {
    minValue: 1,
    // The places are those of all languages together
    shared: true,
    help: 'The form closes once this many were sent, eg. the places on a waiting list'
  })
  return {
    limit,
    full: track.options(
      text('Message when full', {
        multiline: true,
        help: 'Shown instead of the form once it is full'
      }),
      get => ({hidden: !get(limit)})
    )
  }
}

/**
 * A type for form entries: their inputs in a Form tab, the answers visitors
 * sent in a Submissions tab and what happens after sending in Notifications.
 * Keep form entries in a root of their own and link pages to them. With
 * `seo` or `details` a form is a page of its own, with the SEO and Details
 * tabs of `Config.document` at the end.
 */
export function formType<
  Inputs extends Record<string, Input>,
  Fields extends FieldsDefinition = {},
  Tabs extends Record<string, Type> = {},
  Seo extends FieldsDefinition | undefined = undefined,
  Details extends FieldsDefinition | undefined = undefined
>(
  label: string,
  {
    inputs,
    fields,
    tabs: extraTabs = {} as Tabs,
    shared,
    seo,
    details,
    ...config
  }: FormTypeConfig<Inputs, Fields, Tabs, Seo, Details>
): Type<
  FormTypeFields<Extract<keyof Inputs, string>> &
    Fields &
    TabFields<Tabs> &
    FormPageFields<Seo, Details>
> {
  const inputsField = form('Inputs', {inputs, shared})
  const formFields = {
    title: text('Title', {required: true, width: 0.5}),
    path: path('Path', {required: true, width: 0.5}),
    ...fields,
    form: inputsField
  }
  const page =
    seo || details
      ? pageTabs({seo, details}, formFields, ...values(extraTabs))
      : undefined
  const result = type(label, {
    icon: IcRoundRule,
    ...config,
    // Tabs are a section, typed by the fields they hold: the result is cast to
    // the fields of the type below
    fields: <any>(
      tabs(
        tab('Form', {icon: IcRoundEdit, fields: formFields}),
        ...values(extraTabs),
        submissionsTab(inputsField),
        notificationsTab(inputsField),
        ...(page ? [page.seo, page.details] : [])
      )
    )
  })
  // Typed by the fields the tabs hold, which `type` can not infer
  return (page ? asDocument(result) : result) as any
}
