import {Badge, Text} from '#/components.js'
import {RichTextField} from '#/core/field/RichTextField.js'
import type {ImageNode, TextDoc} from '#/core/TextDoc.js'
import {Type} from '#/core/Type.js'
import {entries, isEmptyValue, isRecord} from '#/core/util/Objects.js'
import {RichText} from '#/ui/RichText.js'
import styler from '@alinea/styler'
import type {PropsWithChildren} from 'react'
import type {MergeChange} from '../atoms/mergeChanges.js'
import {
  CompactField,
  type CompactFieldContext,
  CompactRecordFields
} from './CompactField.js'
import css from './EntryMergeChanges.module.css'

const styles = styler(css)

const stateLabel = {
  added: 'Added',
  changed: 'Changed',
  moved: 'Moved',
  removed: 'Removed'
}

/** Counts the changes, eg. "1 added · 2 changed" */
export function changesSummary(changes: Array<MergeChange>): string {
  const counts = entries(stateLabel).flatMap(([state, label]) => {
    const {length} = changes.filter(change => change.state === state)
    return length > 0 ? [`${length} ${label.toLowerCase()}`] : []
  })
  return counts.join(' · ')
}

export interface EntryMergeChangesProps {
  changes: Array<MergeChange>
  context: CompactFieldContext
}

/** The rows, paragraphs or properties of a value, with how they changed */
export function EntryMergeChanges({changes, context}: EntryMergeChangesProps) {
  if (changes.length === 0)
    return (
      <Text color="muted" size="sm">
        Empty
      </Text>
    )
  return (
    <ul className={styles.EntryMergeChanges()}>
      {changes.map((change, index) => (
        <li
          key={index}
          className={styles.EntryMergeChanges.change({[change.state]: true})}
        >
          <div className={styles.EntryMergeChanges.change.value()}>
            <EntryMergeChangeValue change={change} context={context} />
          </div>
          {change.state !== 'same' && !change.inner && (
            <Badge size="sm">{stateLabel[change.state]}</Badge>
          )}
        </li>
      ))}
    </ul>
  )
}

interface EntryMergeChangeValueProps {
  change: MergeChange
  context: CompactFieldContext
}

function EntryMergeChangeValue({change, context}: EntryMergeChangeValueProps) {
  const {field, inner, label, row, state, value} = change
  if (row && isRecord(value)) {
    // The title tells which row it is, when its fields are not all listed
    const title =
      (inner || state === 'same' || state === 'moved') && rowTitle(row, value)
    return (
      <>
        <span className={styles.EntryMergeChanges.type()}>
          {Type.label(row)}
          {title && `: ${title}`}
        </span>
        {inner ? (
          <EntryMergeChanges changes={inner} context={context} />
        ) : (
          !title && (
            <CompactRecordFields
              fields={Type.fields(row)}
              value={value}
              {...context}
            />
          )
        )}
      </>
    )
  }
  return (
    <>
      {label && (
        <span className={styles.EntryMergeChanges.type()}>{label}</span>
      )}
      {inner ? (
        <EntryMergeChanges changes={inner} context={context} />
      ) : field instanceof RichTextField && Array.isArray(value) ? (
        <EntryMergeRichText doc={value as TextDoc} context={context} />
      ) : isEmptyValue(value) ? (
        <Text color="muted">Empty</Text>
      ) : field ? (
        <CompactField field={field} value={value} {...context} />
      ) : (
        String(value)
      )}
    </>
  )
}

function rowTitle(row: Type, value: Record<string, unknown>) {
  return entries(Type.fields(row))
    .map(([key]) => value[key])
    .find(value => typeof value === 'string' && value !== '') as
    | string
    | undefined
}

interface EntryMergeRichTextProps {
  doc: TextDoc
  context: CompactFieldContext
}

function EntryMergeRichText({doc, context}: EntryMergeRichTextProps) {
  // Images link to an entry, their source is only known in queries
  if (doc.length === 1 && doc[0]._type === 'image') {
    const node = doc[0] as ImageNode
    const link = context.links?.get(String(node._entry))
    const src = link?.preview ?? node.src
    return (
      <span className={styles.EntryMergeChanges.image()}>
        {src && (
          <img
            alt=""
            className={styles.EntryMergeChanges.image.preview()}
            src={src}
          />
        )}
        {link?.title ?? (node.alt || 'Image')}
      </span>
    )
  }
  return (
    <RichText
      doc={linkTargets(doc, context) as TextDoc}
      h1={EntryMergeHeading}
      h2={EntryMergeHeading}
      h3={EntryMergeHeading}
      h4={EntryMergeHeading}
      h5={EntryMergeHeading}
      h6={EntryMergeHeading}
      p={<p className={styles.EntryMergeChanges.text()} />}
      ul={<ul className={styles.EntryMergeChanges.items()} />}
      ol={<ol className={styles.EntryMergeChanges.items()} />}
      a={EntryMergeLink}
    />
  )
}

// Without the anchor a heading has on the page
function EntryMergeHeading({children}: PropsWithChildren) {
  return <p className={styles.EntryMergeChanges.heading()}>{children}</p>
}

/** Links to an entry get its title as href, which is shown and not followed */
function linkTargets(value: unknown, context: CompactFieldContext): unknown {
  if (Array.isArray(value)) return value.map(item => linkTargets(item, context))
  if (!isRecord(value)) return value
  if (value._type === 'link') {
    const link = context.links?.get(String(value._entry))
    return link ? {...value, href: link.title} : value
  }
  return {
    ...value,
    content: linkTargets(value.content, context),
    marks: linkTargets(value.marks, context)
  }
}

interface EntryMergeLinkProps extends PropsWithChildren {
  href?: string
}

// Following a link would leave the edits behind
function EntryMergeLink({href, children}: EntryMergeLinkProps) {
  return (
    <>
      <span className={styles.EntryMergeChanges.link()}>{children}</span>
      {href && href !== children && (
        <span className={styles.EntryMergeChanges.link.target()}>
          {' '}
          ({href})
        </span>
      )}
    </>
  )
}
