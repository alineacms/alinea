import {Field} from '#/core/Field.js'
import {ListFieldBase} from '#/core/field/ListField.js'
import {RecordField} from '#/core/field/RecordField.js'
import {RichTextField} from '#/core/field/RichTextField.js'
import {Type} from '#/core/Type.js'
import {entries, isRecord, keys} from '#/core/util/Objects.js'
import {LocalisedField} from '#/field/localiser/Localiser.js'
import {equal} from './ReactiveNode.js'

/** A row, rich text node or property of a value, and what renders it */
interface Part {
  id: string
  value: unknown
  label?: string
  field?: Field
  /** A row or block, with the fields of its type */
  row?: Type
}

export interface MergeChange extends Part {
  state: 'same' | 'added' | 'changed' | 'moved' | 'removed'
  /** What changed within a row, object, list or rich text */
  inner?: Array<MergeChange>
}

/** The parts of a value compared to the value it was edited from */
export function mergeChanges(
  field: Field | undefined,
  base: unknown,
  value: unknown
): Array<MergeChange> {
  const before = parts(field, base)
  const after = parts(field, value)
  if (field instanceof RichTextField) return nodeChanges(before, after)
  const previous = new Map(before.map(part => [part.id, part]))
  const ids = new Set(after.map(part => part.id))
  return [
    ...after.map(part => compare(previous.get(part.id), part)),
    ...before.filter(part => !ids.has(part.id)).map(removed)
  ]
}

function removed(part: Part): MergeChange {
  return {...part, state: 'removed'}
}

function compare(before: Part | undefined, after: Part): MergeChange {
  if (!before) return {...after, state: 'added'}
  if (equal(before.value, after.value)) return {...after, state: 'same'}
  if (equal(unordered(before.value), unordered(after.value)))
    return {...after, state: 'moved'}
  return {...after, state: 'changed', inner: innerChanges(before, after)}
}

/** Only what changed, a row can have many fields */
function innerChanges(before: Part, after: Part) {
  const inner = after.row
    ? compareAll(
        fieldParts(after.row, before.value),
        fieldParts(after.row, after.value)
      )
    : after.label && isComposite(after.field)
      ? mergeChanges(after.field, before.value, after.value)
      : []
  const changed = inner.filter(change => change.state !== 'same')
  return changed.length > 0 ? changed : undefined
}

function compareAll(before: Array<Part>, after: Array<Part>) {
  return after.map((part, index) => compare(before[index], part))
}

function isComposite(field: Field | undefined) {
  return (
    field instanceof ListFieldBase ||
    field instanceof RichTextField ||
    field instanceof RecordField ||
    field instanceof LocalisedField
  )
}

/** Rows carry their order, moving one does not change its content */
function unordered(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(unordered)
  return isRecord(value) ? {...value, _index: undefined} : value
}

/**
 * Paragraphs have no id: the ones that stayed the same line up, those between
 * them are changed as far as they pair, the others were added or removed.
 */
function nodeChanges(
  before: Array<Part>,
  after: Array<Part>
): Array<MergeChange> {
  const same = (i: number, j: number) => equal(before[i].value, after[j].value)
  // The most nodes that line up from each position
  const length = before.map(() => Array<number>(after.length + 1).fill(0))
  length.push(Array<number>(after.length + 1).fill(0))
  for (let i = before.length - 1; i >= 0; i--)
    for (let j = after.length - 1; j >= 0; j--)
      length[i][j] = same(i, j)
        ? length[i + 1][j + 1] + 1
        : Math.max(length[i + 1][j], length[i][j + 1])
  const result = Array<MergeChange>()
  let old = Array<Part>()
  let next = Array<Part>()
  const flush = () => {
    for (const part of next) {
      const index = old.findIndex(candidate => pairs(candidate, part))
      if (index === -1) {
        result.push({...part, state: 'added'})
        continue
      }
      result.push(...old.slice(0, index).map(removed))
      result.push(compare(old[index], part))
      old = old.slice(index + 1)
    }
    result.push(...old.map(removed))
    old = []
    next = []
  }
  let i = 0
  let j = 0
  while (i < before.length || j < after.length) {
    if (i < before.length && j < after.length && same(i, j)) {
      flush()
      result.push({...after[j], state: 'same'})
      i++
      j++
    } else if (
      j === after.length ||
      (i < before.length && length[i + 1][j] >= length[i][j + 1])
    )
      old.push(before[i++])
    else next.push(after[j++])
  }
  flush()
  return result
}

function pairs(before: Part, after: Part) {
  const [a, b] = [node(before.value), node(after.value)]
  return a?._type === b?._type && a?._id === b?._id
}

function node(value: unknown) {
  const item = Array.isArray(value) ? value[0] : value
  return isRecord(item) ? item : undefined
}

/** The parts of a value as its field stores them */
function parts(field: Field | undefined, value: unknown): Array<Part> {
  if (
    (field instanceof ListFieldBase || field instanceof RichTextField) &&
    (Array.isArray(value) || value === undefined || value === null)
  ) {
    // Rows of links have no schema, their field renders them
    const {schema} = Field.options(field) as {schema?: Record<string, Type>}
    return ((value as Array<unknown>) ?? []).map((item, index) => {
      const row = isRecord(item) ? schema?.[item._type as string] : undefined
      const id =
        isRecord(item) && typeof item._id === 'string' ? item._id : `${index}`
      return row ? {id, value: item, row} : {id, value: [item], field}
    })
  }
  if (field instanceof RecordField)
    return fieldParts(Field.options(field).fields as Type, value)
  if (field instanceof LocalisedField && isRecord(value))
    return keys(value).map(locale => ({
      id: locale,
      label: locale,
      value: value[locale],
      field: field.localisation.inner
    }))
  return [{id: '', value, field}]
}

function fieldParts(type: Type, value: unknown): Array<Part> {
  return entries(Type.fields(type))
    .filter(([, field]) => !Field.options(field).hidden)
    .map(([key, field]) => ({
      id: key,
      label: Field.label(field),
      value: isRecord(value) ? value[key] : undefined,
      field
    }))
}
