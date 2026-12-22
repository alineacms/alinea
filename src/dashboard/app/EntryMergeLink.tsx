import {Badge} from '#/components.js'
import {Field} from '#/core/Field.js'
import {getType} from '#/core/Internal.js'
import {Type} from '#/core/Type.js'
import {entries, isEmptyValue, isRecord} from '#/core/util/Objects.js'
import styler from '@alinea/styler'
import type {EntryMergeContext} from '../atoms/entryMerge.js'
import {IcRoundAttachFile, IcRoundLink, IcRoundOpenInNew} from '../icons.js'
import {compactFieldText} from './CompactField.js'
import css from './EntryMergeLink.module.css'

const styles = styler(css)

interface LinkValue extends Record<string, unknown> {
  _type: string
  _entry?: string
  _url?: string
  _target?: string
  _label?: string
}

export function isLink(value: unknown): value is LinkValue {
  return (
    isRecord(value) &&
    typeof value._type === 'string' &&
    (typeof value._entry === 'string' || typeof value._url === 'string')
  )
}

export interface EntryMergeLinkProps {
  field?: Field
  link: LinkValue
  context: EntryMergeContext
  removed?: boolean
}

/** A link as its field shows it, with where it goes */
export function EntryMergeLink({
  field,
  link,
  context,
  removed
}: EntryMergeLinkProps) {
  const options = field ? Field.options(field) : {}
  const {pickers} = options as {
    pickers?: Record<string, {label?: string; fields?: Type}>
  }
  const picker = pickers?.[link._type]
  const linked = context.links.get(String(link._entry))
  const title =
    link._label || (field ? compactFieldText(field, link, context) : link._url)
  const extra = picker?.fields ? entries(Type.fields(picker.fields)) : []
  const details = [
    link._url !== title && link._url,
    link._target === '_blank' && 'Opens in a new tab',
    ...extra
      .filter(([key]) => !isEmptyValue(link[key]))
      .map(
        ([key, field]) =>
          `${Field.label(field)}: ${compactFieldText(field, link[key], context)}`
      )
  ].filter(Boolean)
  return (
    <span className={styles.EntryMergeLink()}>
      {linked?.preview && (
        <img
          alt=""
          className={styles.EntryMergeLink.preview({removed})}
          src={linked.preview}
        />
      )}
      {link._type !== 'image' && (
        <EntryMergeLinkBadge
          kind={link._type}
          type={linked?.type}
          fallback={picker?.label ?? link._type}
        />
      )}
      <span className={styles.EntryMergeLink.title({removed})}>{title}</span>
      {details.length > 0 && (
        <span className={styles.EntryMergeLink.details({removed})}>
          {details.join(' · ')}
        </span>
      )}
    </span>
  )
}

interface EntryMergeLinkBadgeProps {
  kind: string
  /** The type of the linked entry */
  type?: Type
  fallback: string
}

function EntryMergeLinkBadge({kind, type, fallback}: EntryMergeLinkBadgeProps) {
  if (kind === 'entry' && type)
    return (
      <Badge icon={getType(type).icon ?? IcRoundLink} size="sm" color="primary">
        {Type.label(type)}
      </Badge>
    )
  const icons: Record<string, typeof IcRoundLink> = {
    url: IcRoundOpenInNew,
    file: IcRoundAttachFile
  }
  return (
    <Badge icon={icons[kind] ?? IcRoundLink} size="sm" color="primary">
      {kind === 'file' ? 'File' : fallback}
    </Badge>
  )
}
