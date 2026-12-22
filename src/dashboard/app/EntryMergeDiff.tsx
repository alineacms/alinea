import {Badge} from '#/components.js'
import {Field} from '#/core/Field.js'
import {getType} from '#/core/Internal.js'
import {RichTextField} from '#/core/field/RichTextField.js'
import {Node, type TextDoc, TextNode, textDoc} from '#/core/TextDoc.js'
import {Type} from '#/core/Type.js'
import {isEmptyValue, isRecord} from '#/core/util/Objects.js'
import {CodeField} from '#/field/code/CodeField.js'
import {DateField} from '#/field/date/DateField.js'
import {JsonField} from '#/field/json/JsonField.js'
import {TimeField} from '#/field/time/TimeField.js'
import {RichText} from '#/ui/RichText.js'
import styler from '@alinea/styler'
import type {PropsWithChildren, ReactNode} from 'react'
import {
  changedParts,
  type EntryMergeContext,
  type MergeValueType
} from '../atoms/entryMerge.js'
import {
  diff,
  type DiffRun,
  docDiff,
  inlineDiff,
  type NodeChange
} from '../atoms/mergeDiff.js'
import {compactFieldText} from './CompactField.js'
import {EntryMergeLink, isLink} from './EntryMergeLink.js'
import css from './EntryMergeDiff.module.css'

const styles = styler(css)

export interface EntryMergeDiffProps {
  part: MergeValueType
  base: unknown
  value: unknown
  context: EntryMergeContext
}

/** What changed in a value: removed is struck through, added is marked */
export function EntryMergeDiff({
  part,
  base,
  value,
  context
}: EntryMergeDiffProps) {
  if (part.row && !value) return <EntryMergeNote>Removed</EntryMergeNote>
  // Every field of a new row was added
  const before = part.row ? (base ?? {}) : base
  const changes = changedParts(part, before, value)
  if (part.row && changes.every(change => change.path.length === 0))
    return <EntryMergeNote>{base ? 'Moved' : 'Added'}</EntryMergeNote>
  return (
    <span className={styles.EntryMergeDiff()}>
      {changes.map(change => (
        <span
          key={change.path.join('/')}
          className={styles.EntryMergeDiff.part()}
        >
          {change.labels.length > 0 && (
            <span className={styles.EntryMergeDiff.label()}>
              {change.labels.join(' › ')}
            </span>
          )}
          {change.row ? (
            <EntryMergeDiff
              part={change}
              base={change.base}
              value={change.value}
              context={context}
            />
          ) : (
            <EntryMergeValue
              part={change}
              base={change.base}
              value={change.value}
              context={context}
            />
          )}
        </span>
      ))}
    </span>
  )
}

function EntryMergeValue({part, base, value, context}: EntryMergeDiffProps) {
  const {field, row} = part
  if (row) return <EntryMergeNote>{value ? 'Moved' : 'Removed'}</EntryMergeNote>
  if (field instanceof RichTextField)
    return (
      <EntryMergeDoc
        part={part}
        base={textDoc(base)}
        value={textDoc(value)}
        context={context}
      />
    )
  if (isText(field, base) && isText(field, value))
    return (
      <span
        className={styles.EntryMergeDiff.text({
          code: field instanceof CodeField
        })}
      >
        <EntryMergeText
          before={textNodes(base)}
          after={textNodes(value)}
          context={context}
        />
        {!value && <EntryMergeNote> Removed</EntryMergeNote>}
      </span>
    )
  if (isPlainList(base) && isPlainList(value))
    return (
      <span className={styles.EntryMergeDiff.tags()}>
        {diff(base ?? [], value ?? []).flatMap((run, index) =>
          tagStates.flatMap(state =>
            (run[state] ?? []).map(item => (
              <EntryMergeTag key={`${index}/${item}/${state}`} state={state}>
                {textOf(field, [item], context)}
              </EntryMergeTag>
            ))
          )
        )}
      </span>
    )
  if (hasLinks(base) || hasLinks(value))
    return (
      <span className={styles.EntryMergeDiff.links()}>
        {[base]
          .flat()
          .filter(isLink)
          .map((link, index) => (
            <EntryMergeRemoved key={`removed-${index}`} box>
              <EntryMergeLink
                field={field}
                link={link}
                context={context}
                removed
              />
            </EntryMergeRemoved>
          ))}
        {[value]
          .flat()
          .filter(isLink)
          .map((link, index) => (
            <EntryMergeAdded key={`added-${index}`} box>
              <EntryMergeLink field={field} link={link} context={context} />
            </EntryMergeAdded>
          ))}
      </span>
    )
  return (
    <span
      className={styles.EntryMergeDiff.text({
        code: field instanceof CodeField || field instanceof JsonField
      })}
    >
      {!isEmptyValue(base) && (
        <EntryMergeRemoved>{textOf(field, base, context)}</EntryMergeRemoved>
      )}{' '}
      {isEmptyValue(value) ? (
        <EntryMergeNote>Removed</EntryMergeNote>
      ) : (
        <EntryMergeAdded>{textOf(field, value, context)}</EntryMergeAdded>
      )}
    </span>
  )
}

function hasLinks(value: unknown) {
  return [value].flat().some(isLink)
}

const tagStates = ['same', 'removed', 'added'] as const

interface EntryMergeTagProps extends PropsWithChildren {
  state: (typeof tagStates)[number]
}

function EntryMergeTag({state, children}: EntryMergeTagProps) {
  const tag = (
    <Badge className={styles.EntryMergeDiff.tag({[state]: true})}>
      {children}
    </Badge>
  )
  if (state === 'removed')
    return <del className={styles.EntryMergeDiff.tags.item()}>{tag}</del>
  if (state === 'added')
    return <ins className={styles.EntryMergeDiff.tags.item()}>{tag}</ins>
  return tag
}

function textOf(
  field: Field | undefined,
  value: unknown,
  context: EntryMergeContext
) {
  return field ? compactFieldText(field, value, context) : JSON.stringify(value)
}

/** Text an editor typed, not the key of an option, a date or a time */
function isText(
  field: Field | undefined,
  value: unknown
): value is string | null | undefined {
  if (field instanceof DateField || field instanceof TimeField) return false
  if (field && 'options' in Field.options(field)) return false
  return typeof value === 'string' || value === null || value === undefined
}

function isPlainList(value: unknown): value is Array<string> | null {
  if (value === null || value === undefined) return true
  return Array.isArray(value) && value.every(item => typeof item === 'string')
}

function textNodes(text: string | null | undefined): TextDoc {
  return text ? [{_type: 'text', text}] : []
}

interface EntryMergeDocProps {
  part: MergeValueType
  base: TextDoc
  value: TextDoc
  context: EntryMergeContext
}

function EntryMergeDoc({part, base, value, context}: EntryMergeDocProps) {
  return (
    <span className={styles.EntryMergeDiff.doc()}>
      {docDiff(base, value).map((change, index) =>
        typeof change === 'number' ? (
          <EntryMergeNote key={index}>
            {change} unchanged {change === 1 ? 'paragraph' : 'paragraphs'}
          </EntryMergeNote>
        ) : (
          <EntryMergeNode
            key={index}
            change={change}
            field={part.field}
            context={context}
          />
        )
      )}
      {value.length === 0 && <EntryMergeNote>Removed</EntryMergeNote>}
    </span>
  )
}

interface EntryMergeNodeProps {
  change: NodeChange
  field?: Field
  context: EntryMergeContext
}

function EntryMergeNode({change, field, context}: EntryMergeNodeProps) {
  const {before, after} = change
  const node = (before ?? after)!
  const {schema} = (field ? Field.options(field) : {}) as {
    schema?: Record<string, NonNullable<MergeValueType['row']>>
  }
  const row = schema?.[node._type]
  if (row)
    return (
      <span
        className={styles.EntryMergeDiff.box({
          added: !before,
          removed: !after
        })}
      >
        <Badge icon={getType(row).icon} size="sm" color="primary">
          {Type.label(row)}
        </Badge>{' '}
        <EntryMergeDiff
          part={{row}}
          base={before}
          value={after}
          context={context}
        />
      </span>
    )
  if (before && after && isLine(before) && isLine(after))
    return (
      <span
        className={styles.EntryMergeDiff.line({
          heading: after._type === 'heading'
        })}
      >
        <EntryMergeText
          before={before.content ?? []}
          after={after.content ?? []}
          context={context}
        />
      </span>
    )
  return (
    <>
      {before && (
        <EntryMergeRemoved box>
          <EntryMergeRichText doc={[before]} context={context} />
        </EntryMergeRemoved>
      )}
      {after && (
        <EntryMergeAdded box>
          <EntryMergeRichText doc={[after]} context={context} />
        </EntryMergeAdded>
      )}
    </>
  )
}

function isLine(node: Node): node is Node & {content?: TextDoc} {
  return node._type === 'paragraph' || node._type === 'heading'
}

interface EntryMergeTextProps {
  before: TextDoc
  after: TextDoc
  context: EntryMergeContext
}

/** Text with the words that changed */
function EntryMergeText({before, after, context}: EntryMergeTextProps) {
  const runs = inlineDiff(before, after)
  return runs.map((run, index) => (
    <EntryMergeRun
      key={index}
      run={
        run.same
          ? {
              ...run,
              same: shorten(run.same, index > 0, index < runs.length - 1)
            }
          : run
      }
      render={nodes => <EntryMergeRichText doc={nodes} context={context} />}
    />
  ))
}

const contextLength = 60

/** Keeps the text around the changes, long texts are mostly the same */
function shorten(
  nodes: Array<Node>,
  changedBefore: boolean,
  changedAfter: boolean
): Array<Node> {
  const [node] = nodes
  if (nodes.length !== 1 || !Node.isText(node)) return nodes
  const text = node[TextNode.text] ?? ''
  if (text.length < contextLength * 3) return nodes
  const start = changedBefore
    ? text.slice(0, contextLength).replace(/\S*$/, '')
    : ''
  const end = changedAfter ? text.slice(-contextLength).replace(/^\S*/, '') : ''
  if (!start && !end) return nodes
  return [{...node, [TextNode.text]: `${start}…${end}`}]
}

interface EntryMergeRunProps<Item> {
  run: DiffRun<Item>
  render(items: Array<Item>): ReactNode
}

function EntryMergeRun<Item>({run, render}: EntryMergeRunProps<Item>) {
  const {same, removed, added} = run
  if (same) return <span>{render(same)}</span>
  return (
    <>
      {removed.length > 0 && (
        <EntryMergeRemoved>{render(removed)}</EntryMergeRemoved>
      )}
      {removed.length > 0 && added.length > 0 && ' '}
      {added.length > 0 && <EntryMergeAdded>{render(added)}</EntryMergeAdded>}
    </>
  )
}

interface EntryMergeMarkProps extends PropsWithChildren {
  /** Around a paragraph, block or link, rather than words */
  box?: boolean
}

function EntryMergeRemoved({box, children}: EntryMergeMarkProps) {
  return (
    <del
      className={
        box
          ? styles.EntryMergeDiff.box({removed: true})
          : styles.EntryMergeDiff.removed()
      }
    >
      {children}
    </del>
  )
}

function EntryMergeAdded({box, children}: EntryMergeMarkProps) {
  return (
    <ins
      className={
        box
          ? styles.EntryMergeDiff.box({added: true})
          : styles.EntryMergeDiff.added()
      }
    >
      {children}
    </ins>
  )
}

function EntryMergeNote({children}: PropsWithChildren) {
  return <span className={styles.EntryMergeDiff.note()}>{children}</span>
}

interface EntryMergeRichTextProps {
  doc: TextDoc
  context: EntryMergeContext
}

function EntryMergeRichText({doc, context}: EntryMergeRichTextProps) {
  // Images link to an entry, their source is only known in queries
  if (doc.length === 1 && doc[0]._type === 'image') {
    const node = doc[0] as Node & {_entry?: string; src?: string; alt?: string}
    const link = context.links.get(String(node._entry))
    const src = link?.preview ?? node.src
    return (
      <span className={styles.EntryMergeDiff.image()}>
        {src && (
          <img
            alt=""
            className={styles.EntryMergeDiff.image.preview()}
            src={src}
          />
        )}
        <span className={styles.EntryMergeDiff.image.title()}>
          {link?.title ?? (node.alt || 'Image')}
        </span>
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
      p={<span className={styles.EntryMergeDiff.line()} />}
      ul={<ul className={styles.EntryMergeDiff.list()} />}
      ol={<ol className={styles.EntryMergeDiff.list()} />}
      a={EntryMergeAnchor}
    />
  )
}

/** Links to an entry get its title as href, which is shown and not followed */
function linkTargets(value: unknown, context: EntryMergeContext): unknown {
  if (Array.isArray(value)) return value.map(item => linkTargets(item, context))
  if (!isRecord(value)) return value
  if (value._type === 'link') {
    const link = context.links.get(String(value._entry))
    return link ? {...value, href: link.title} : value
  }
  return {
    ...value,
    content: linkTargets(value.content, context),
    marks: linkTargets(value.marks, context)
  }
}

// Without the anchor a heading has on the page
function EntryMergeHeading({children}: PropsWithChildren) {
  return (
    <span className={styles.EntryMergeDiff.line({heading: true})}>
      {children}
    </span>
  )
}

interface EntryMergeAnchorProps extends PropsWithChildren {
  href?: string
}

// Following a link would leave the edits behind
function EntryMergeAnchor({href, children}: EntryMergeAnchorProps) {
  return (
    <>
      <span className={styles.EntryMergeDiff.link()}>{children}</span>
      {href && href !== children && (
        <span className={styles.EntryMergeDiff.link.target()}> ({href})</span>
      )}
    </>
  )
}
