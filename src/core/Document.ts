import {IcRoundBolt, IcRoundInfo} from '#/dashboard/icons.js'
import {
  MetadataField,
  metadata as createMetadata,
  metadataDetails,
  metadataPreviews
} from '#/field/metadata.js'
import {type PathField, path as createPath} from '#/field/path.js'
import {tab} from '#/field/tabs.js'
import {type TextField, type TextOptions, text} from '#/field/text.js'
import type {WithoutLabel} from './Field.js'
import {
  type ContainerTypeConfig,
  type FieldsDefinition,
  type TabFields,
  Type,
  type TypeConfig,
  type
} from './Type.js'
import {values} from './util/Objects.js'

export type Document = {
  title: TextField
  path: PathField
  metadata: MetadataField
}

export type DocumentConfig<Fields, Seo, Details, Tabs = {}> = (
  | TypeConfig<Fields>
  | ContainerTypeConfig<Fields>
) & {
  /** Tabs after the Details tab, eg. an Analytics tab with a view */
  tabs?: Tabs
  /** Fields shown in the SEO tab, above the previews */
  seo?: Seo
  /** Fields shown in the Details tab, above the created and updated details */
  details?: Details
}

export interface DocumentSeoOptions<Fields> {
  /** Options for the SEO title, eg. `validate` */
  title?: WithoutLabel<TextOptions>
  /** Options for the SEO description */
  description?: WithoutLabel<TextOptions>
  /** Fields shown above the previews */
  fields?: Fields
}

export interface DocumentDetailsOptions<Fields> {
  /** Fields shown above the created and updated details */
  fields?: Fields
}

/** The title and path of a document */
function documentFields(): {title: TextField; path: PathField} {
  return {
    title: text('Title', {required: true, width: 0.5}),
    path: createPath('Path', {required: true, width: 0.5})
  }
}

/** The SEO tab of a document, with the metadata field and its previews */
function seoTab<Fields extends FieldsDefinition = {}>({
  fields = {} as Fields,
  title,
  description
}: DocumentSeoOptions<Fields> = {}): Type<
  {metadata: MetadataField} & NoInfer<Fields>
> {
  const metadata = createMetadata('Metadata', {
    title,
    description,
    sections: true
  })
  return tab('SEO', {
    icon: IcRoundBolt,
    fields: {metadata, ...fields, ...metadataPreviews()}
  })
}

/** The Details tab of a document, with the details of the metadata field */
function detailsTab<Fields extends FieldsDefinition = {}>({
  fields = {} as Fields
}: DocumentDetailsOptions<Fields> = {}): Type<NoInfer<Fields>> {
  return tab('Details', {
    icon: IcRoundInfo,
    fields: {...fields, ...metadataDetails()}
  })
}

/** A type for pages: a title and path, and the SEO and Details tabs */
export function document<
  Fields extends FieldsDefinition = {},
  Seo extends FieldsDefinition = {},
  Details extends FieldsDefinition = {},
  Tabs extends Record<string, Type> = {}
>(
  label: string,
  {
    // Older configs add `metadata: Field.metadata()`, the SEO tab has it
    fields: {metadata: _, ...fields} = {} as Fields,
    seo,
    details,
    tabs,
    ...config
  }: DocumentConfig<Fields, Seo, Details, Tabs>
): Type<Document & Fields & Seo & Details & TabFields<Tabs>> {
  // TabFields can't resolve generic tabs, the cast restates the result
  const result: Type = type(label, {
    ...config,
    fields: {...document.fields(), ...fields},
    tabs: {
      seo: document.seo({fields: seo}),
      details: document.details({fields: details}),
      ...tabs
    }
  })
  return result as Type<Document & Fields & Seo & Details & TabFields<Tabs>>
}

document.fields = documentFields
document.seo = seoTab
document.details = detailsTab

/** Whether entries of `type` are pages, with a metadata field */
export function isDocument(type: Type): boolean {
  return values(Type.fields(type)).some(field => field instanceof MetadataField)
}
