import {Field} from '#/core/Field.js'
import {ListFieldBase} from '#/core/field/ListField.js'
import {RecordField} from '#/core/field/RecordField.js'
import {RichTextField} from '#/core/field/RichTextField.js'
import {Type} from '#/core/Type.js'
import {entries, isRecord, keys} from '#/core/util/Objects.js'
import {LocalisedField} from '#/field/localiser/Localiser.js'
import {TextField} from '#/field/text/TextField.js'
import {equal, isRows} from './ReactiveNode.js'

/** What renders a value: its field, or the type of a row or block */
export interface MergeValueType {
  field?: Field
  row?: Type
}

interface MergePart extends MergeValueType {
  path: Array<string>
  /** Leads to the part: labels of fields and titles of rows */
  labels: Array<string>
}

/** The smallest part of the entry both editors changed */
export interface EntryMergeConflict extends MergePart {
  /** The value both editors started from */
  base: unknown
  mine: unknown
  theirs: unknown
}

export interface EntryMergeChange extends MergePart {
  base: unknown
  value: unknown
}

export interface EntryMerge extends EntryMergeContext {
  /** Who saved the entry meanwhile, and when */
  name?: string
  date?: number
  conflicts: Array<EntryMergeConflict>
  /** Their other changes, which are merged without a question */
  merged: Array<EntryMergeChange>
}

export interface EntryMergeLink {
  title: string
  type?: Type
  preview?: string
}

/** What it takes to show the values of the entry */
export interface EntryMergeContext {
  /** The locale of the entry, picks the value of localised fields */
  locale: string | null
  /** Titles and previews of the entries the values link to, by id */
  links: ReadonlyMap<string, EntryMergeLink>
}

export interface EntryMergeInput extends EntryMergeContext {
  type: Type
  loaded: Record<string, unknown>
  mine: Record<string, unknown>
  theirs: Record<string, unknown>
  conflicts: Array<Array<string>>
  name?: string
  date?: number
}

/** What the merge dialog shows of a merge with conflicts */
export function entryMerge({
  type,
  loaded,
  mine,
  theirs,
  conflicts: paths,
  ...input
}: EntryMergeInput): EntryMerge {
  const conflicts = Array<EntryMergeConflict>()
  // The shortest first: a value that is chosen as a whole includes its parts
  for (const path of paths.toSorted((a, b) => a.length - b.length)) {
    const conflict = conflictAt(type, path, [loaded, mine, theirs])
    if (!conflicts.some(other => overlaps(other.path, conflict.path)))
      conflicts.push(conflict)
  }
  const order = keys(Type.fields(type))
  conflicts.sort((a, b) => order.indexOf(a.path[0]) - order.indexOf(b.path[0]))
  const merged = changedParts({row: type}, loaded, theirs).filter(
    change =>
      change.path.length > 0 &&
      !isStamp(change.path) &&
      !conflicts.some(conflict => overlaps(conflict.path, change.path))
  )
  return {...input, conflicts, merged}
}

/** Follows the path as far as fields and rows can tell its parts apart */
function conflictAt(
  type: Type,
  path: Array<string>,
  values: Array<unknown>
): EntryMergeConflict {
  let part: MergeValueType = {row: type}
  const labels = Array<string>()
  let depth = 0
  for (const id of path) {
    const next = childOf(part, id, values)
    if (!next) break
    ;({part, values} = next)
    if (next.label) labels.push(next.label)
    depth++
  }
  const [base, mine, theirs] = values
  // A path without a field is still a change to choose
  if (depth === 0) {
    const [key] = path
    const at = values.map(value => (isRecord(value) ? value[key] : undefined))
    return {
      path: [key],
      labels: [key],
      base: at[0],
      mine: at[1],
      theirs: at[2]
    }
  }
  return {...part, path: path.slice(0, depth), labels, base, mine, theirs}
}

/** What changed from the base to the value, split up as far as possible */
export function changedParts(
  part: MergeValueType,
  base: unknown,
  value: unknown
): Array<EntryMergeChange> {
  if (equal(base, value)) return []
  const inner = childIds(part, base, value).flatMap(id => {
    const child = childOf(part, id, [base, value])
    if (!child) return []
    return changedParts(child.part, child.values[0], child.values[1]).map(
      change => ({
        ...change,
        path: [id, ...change.path],
        labels: child.label ? [child.label, ...change.labels] : change.labels
      })
    )
  })
  return inner.length > 0
    ? inner
    : [{...part, path: [], labels: [], base, value}]
}

function childIds(
  {field, row}: MergeValueType,
  base: unknown,
  value: unknown
): Array<string> {
  // A list that was never filled in is empty
  const [before, after] = [base ?? [], value ?? []]
  if (isRows(before) && isRows(after))
    return Array.from(new Set([...after, ...before].map(item => item._id)))
  if (!isRecord(base) || !isRecord(value)) return []
  if (field instanceof LocalisedField) return keys({...base, ...value})
  const type = row ?? recordType(field)
  if (!type) return []
  return entries(Type.fields(type))
    .filter(([, field]) => !Field.options(field).hidden)
    .map(([key]) => key)
}

interface MergeChild {
  part: MergeValueType
  label?: string
  values: Array<unknown>
}

function childOf(
  {field, row}: MergeValueType,
  id: string,
  values: Array<unknown>
): MergeChild | undefined {
  const properties = () =>
    values.map(value => (isRecord(value) ? value[id] : undefined))
  if (field instanceof LocalisedField)
    return {
      part: {field: field.localisation.inner},
      label: id,
      values: properties()
    }
  const type = row ?? recordType(field)
  if (type) {
    const field = Type.field(type, id)
    if (!field) return undefined
    return {part: {field}, label: Field.label(field), values: properties()}
  }
  if (!(field instanceof ListFieldBase || field instanceof RichTextField))
    return undefined
  if (!values.some(isRows)) return undefined
  const rows = values.map(value =>
    isRows(value) ? value.find(item => item._id === id) : undefined
  ) as Array<Record<string, unknown> | undefined>
  const known = rows.find(Boolean)
  // Rows of links have no schema, their field renders them
  const {schema} = Field.options(field) as {schema?: Record<string, Type>}
  const rowType = schema?.[known?._type as string]
  if (!known || !rowType) return {part: {field}, values: rows}
  return {part: {row: rowType}, label: rowLabel(rowType, known), values: rows}
}

function recordType(field: Field | undefined): Type | undefined {
  if (field instanceof RecordField) return Field.options(field).fields as Type
}

/** The first text of a row tells which one it is */
function rowLabel(row: Type, value: Record<string, unknown>): string {
  const title = entries(Type.fields(row))
    .filter(([, field]) => field instanceof TextField)
    .map(([key]) => value[key])
    .find(value => typeof value === 'string' && value !== '')
  return (title as string) ?? Type.label(row)
}

function overlaps(a: Array<string>, b: Array<string>) {
  const length = Math.min(a.length, b.length)
  return equal(a.slice(0, length), b.slice(0, length))
}

// Every save stamps who saved it in the metadata, which is not an edit
function isStamp([key, stamp]: Array<string>) {
  return key === 'metadata' && (stamp === 'updatedAt' || stamp === 'updatedBy')
}

/** The ids of the entries the values of the fields link to */
export function linkedIds(
  type: Type,
  keys: Array<string>,
  values: Array<Record<string, unknown>>
): Array<string> {
  const ids = keys.flatMap(key => {
    const field = Type.field(type, key)
    if (!field) return []
    const label = Field.label(field)
    return values.flatMap(value =>
      Field.references(field, value[key], {path: [key], label, labels: [label]})
    )
  })
  return Array.from(new Set(ids.map(reference => reference.targetId)))
}
