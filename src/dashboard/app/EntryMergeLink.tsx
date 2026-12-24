import {
  Badge,
  DataList,
  DataListItem,
  DataListLabel,
  DataListValue,
  SortableList,
  SortableListItem,
  SortableListItemContent,
  SortableListItemDescription,
  SortableListItemHeader,
  SortableListItemTitle
} from '#/components.js'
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

export interface LinkValue extends Record<string, unknown> {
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

export interface EntryMergeLinksProps {
  field?: Field
  removed: Array<LinkValue>
  added: Array<LinkValue>
  context: EntryMergeContext
}

/** Links as the rows of their field */
export function EntryMergeLinks({
  field,
  removed,
  added,
  context
}: EntryMergeLinksProps) {
  return (
    <SortableList className={styles.EntryMergeLinks()}>
      {removed.map((link, index) => (
        <EntryMergeLink
          key={`removed-${index}`}
          field={field}
          link={link}
          context={context}
          removed
        />
      ))}
      {added.map((link, index) => (
        <EntryMergeLink
          key={`added-${index}`}
          field={field}
          link={link}
          context={context}
        />
      ))}
    </SortableList>
  )
}

interface EntryMergeLinkProps {
  field?: Field
  link: LinkValue
  context: EntryMergeContext
  removed?: boolean
}

function EntryMergeLink({field, link, context, removed}: EntryMergeLinkProps) {
  const options = field ? Field.options(field) : {}
  const {pickers} = options as {
    pickers?: Record<string, {label?: string; fields?: Type}>
  }
  const picker = pickers?.[link._type]
  const linked = context.links.get(String(link._entry))
  const title =
    link._label ||
    (field
      ? compactFieldText(field, link, context)
      : (linked?.title ?? 'Image'))
  const preview =
    linked?.preview ?? (link._type === 'image' ? link._url : undefined)
  const extra = picker?.fields ? entries(Type.fields(picker.fields)) : []
  // Links with the same title still tell apart
  const details = extra
    .filter(([key]) => !isEmptyValue(link[key]))
    .map(([key, field]) => [
      Field.label(field),
      compactFieldText(field, link[key], context)
    ])
  if (link._target === '_blank') details.unshift(['Opens in', 'New tab'])
  if (link._url && link._url !== title && !link._url.startsWith('data:'))
    details.unshift(['URL', link._url])
  const Mark = removed ? 'del' : 'ins'
  return (
    <SortableListItem
      className={styles.EntryMergeLink({removed, added: !removed})}
    >
      <SortableListItemHeader className={styles.EntryMergeLink.header()}>
        <SortableListItemTitle>
          {preview && (
            <img
              alt=""
              className={styles.EntryMergeLink.preview()}
              src={preview}
            />
          )}
          {link._type !== 'image' && (
            <EntryMergeLinkBadge
              kind={link._type}
              type={linked?.type}
              fallback={picker?.label ?? link._type}
            />
          )}
          <SortableListItemDescription
            className={styles.EntryMergeLink.title()}
          >
            <Mark className={styles.EntryMergeLink.mark()}>{title}</Mark>
          </SortableListItemDescription>
        </SortableListItemTitle>
      </SortableListItemHeader>
      {details.length > 0 && (
        <SortableListItemContent className={styles.EntryMergeLink.details()}>
          <DataList className={styles.EntryMergeLink.details.list()}>
            {details.map(([label, value]) => (
              <DataListItem key={label}>
                <DataListLabel>{label}</DataListLabel>
                <DataListValue>{value}</DataListValue>
              </DataListItem>
            ))}
          </DataList>
        </SortableListItemContent>
      )}
    </SortableListItem>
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
