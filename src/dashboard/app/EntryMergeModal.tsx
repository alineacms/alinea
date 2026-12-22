import {
  Button,
  Heading,
  RadioGroup,
  RadioGroupItem,
  Text,
  Timestamp
} from '#/components.js'
import {RichTextField} from '#/core/field/RichTextField.js'
import {isEmptyValue, isRecord} from '#/core/util/Objects.js'
import styler from '@alinea/styler'
import {useState} from 'react'
import type {
  EntryMerge,
  EntryMergeField,
  MergeChoice
} from '../atoms/entryMerge.js'
import {mergeChanges} from '../atoms/mergeChanges.js'
import {
  IcRoundArrowBack,
  IcRoundCheck,
  IcRoundChevronRight,
  IcRoundSave
} from '../icons.js'
import {CompactField, type CompactFieldContext} from './CompactField.js'
import {changesSummary, EntryMergeChanges} from './EntryMergeChanges.js'
import css from './EntryMergeModal.module.css'
import {
  DashboardModal,
  DashboardModalContent,
  DashboardModalDialog,
  DashboardModalFooter
} from './ui/DashboardModal.js'

const styles = styler(css)

export interface EntryMergeModalProps {
  merge?: EntryMerge
  /** The edits were published, rather than saved as a draft */
  publish?: boolean
  onApply(choices: Record<string, MergeChoice>): void
  onDiscard(): void
  onClose(): void
}

/** Choose per field which edits to keep when both editors changed it */
export function EntryMergeModal({
  merge,
  publish,
  onApply,
  onDiscard,
  onClose
}: EntryMergeModalProps) {
  return (
    <DashboardModal
      open={Boolean(merge)}
      onOpenChange={open => {
        if (!open) onClose()
      }}
    >
      {merge && (
        <EntryMergeDialog
          key={merge.date}
          merge={merge}
          publish={publish}
          onApply={onApply}
          onDiscard={onDiscard}
        />
      )}
    </DashboardModal>
  )
}

interface EntryMergeDialogProps {
  merge: EntryMerge
  publish?: boolean
  onApply(choices: Record<string, MergeChoice>): void
  onDiscard(): void
}

function EntryMergeDialog({
  merge,
  publish,
  onApply,
  onDiscard
}: EntryMergeDialogProps) {
  const [choices, setChoices] = useState(
    () =>
      Object.fromEntries(
        merge.fields.map(field => [field.key, field.simple ? 'yours' : 'merge'])
      ) as Record<string, MergeChoice>
  )
  const [reviewing, setReviewing] = useState<string>()
  const theirLabel = merge.name ? `${merge.name}'s` : 'Theirs'
  const context = {locale: merge.locale, links: merge.links}
  const detail = merge.fields.find(field => field.key === reviewing)
  const choose = (key: string) => (choice: MergeChoice) =>
    setChoices(current => ({...current, [key]: choice}))
  return (
    <DashboardModalDialog
      label={`${merge.name ?? 'Someone'} saved this page while you were editing`}
    >
      <DashboardModalContent>
        {detail ? (
          <EntryMergeDetail
            field={detail}
            context={context}
            theirLabel={theirLabel}
            choice={choices[detail.key]}
            onChoice={choose(detail.key)}
            onBack={() => setReviewing(undefined)}
          />
        ) : (
          <>
            {(merge.date !== undefined || merge.merged.length > 0) && (
              <Text as="p" size="sm" color="muted">
                {merge.date !== undefined && (
                  <>
                    Saved <Timestamp date={merge.date} format="relative" />
                  </>
                )}
                {merge.date !== undefined && merge.merged.length > 0 && ' · '}
                {merge.merged.length > 0 &&
                  `Merged automatically: ${merge.merged.join(', ')}`}
              </Text>
            )}
            <Text as="p">
              You both changed these fields, choose what to keep.
            </Text>
            <ul className={styles.EntryMergeModal.fields()}>
              {merge.fields.map(field => (
                <li key={field.key} className={styles.EntryMergeModal.field()}>
                  <div className={styles.EntryMergeModal.field.header()}>
                    <Text weight="medium">{field.label}</Text>
                    {canReview(field) && (
                      <Button
                        variant="link"
                        size="sm"
                        icon={IcRoundChevronRight}
                        onClick={() => setReviewing(field.key)}
                      >
                        Review changes
                      </Button>
                    )}
                  </div>
                  <EntryMergeChoices
                    field={field}
                    context={context}
                    theirLabel={theirLabel}
                    choice={choices[field.key]}
                    onChoice={choose(field.key)}
                  />
                </li>
              ))}
            </ul>
          </>
        )}
      </DashboardModalContent>
      <DashboardModalFooter>
        <Button variant="ghost" onClick={onDiscard}>
          Discard my changes
        </Button>
        <Button
          color="primary"
          icon={publish ? IcRoundCheck : IcRoundSave}
          onClick={() => onApply(choices)}
        >
          {publish ? 'Apply and publish' : 'Apply and save draft'}
        </Button>
      </DashboardModalFooter>
    </DashboardModalDialog>
  )
}

interface EntryMergeChoicesProps {
  field: EntryMergeField
  context: CompactFieldContext
  theirLabel: string
  choice: MergeChoice
  onChoice(choice: MergeChoice): void
}

function EntryMergeChoices({
  field,
  context,
  theirLabel,
  choice,
  onChoice
}: EntryMergeChoicesProps) {
  return (
    <RadioGroup
      aria-label={field.label}
      variant="card"
      orientation="horizontal"
      value={choice}
      onValueChange={value => onChoice(value as MergeChoice)}
    >
      <RadioGroupItem
        value="yours"
        description={
          <EntryMergeValue
            field={field}
            context={context}
            value={field.yours}
          />
        }
      >
        Yours
      </RadioGroupItem>
      <RadioGroupItem
        value="theirs"
        description={
          <EntryMergeValue
            field={field}
            context={context}
            value={field.theirs}
          />
        }
      >
        {theirLabel}
      </RadioGroupItem>
      {!field.simple && (
        <RadioGroupItem
          value="merge"
          description={
            <span className={styles.EntryMergeModal.hint()}>
              Yours is kept where you changed the same part
            </span>
          }
        >
          Combine both
        </RadioGroupItem>
      )}
    </RadioGroup>
  )
}

interface EntryMergeDetailProps extends EntryMergeChoicesProps {
  onBack(): void
}

/** The rows, paragraphs or text each editor changed in a field */
function EntryMergeDetail({onBack, ...props}: EntryMergeDetailProps) {
  const {field, context, theirLabel} = props
  return (
    <div className={styles.EntryMergeModal.detail()}>
      <div>
        <Button
          variant="ghost"
          size="sm"
          icon={IcRoundArrowBack}
          onClick={onBack}
        >
          All fields
        </Button>
      </div>
      <Heading as="h3" size="sm">
        {field.label}
      </Heading>
      <div className={styles.EntryMergeModal.sides()}>
        <EntryMergeSide
          field={field}
          context={context}
          title="Yours"
          value={field.yours}
        />
        <EntryMergeSide
          field={field}
          context={context}
          title={theirLabel}
          value={field.theirs}
        />
      </div>
      <EntryMergeChoices {...props} />
    </div>
  )
}

interface EntryMergeSideProps {
  field: EntryMergeField
  context: CompactFieldContext
  title: string
  value: unknown
}

function EntryMergeSide({field, context, title, value}: EntryMergeSideProps) {
  return (
    <section aria-label={title} className={styles.EntryMergeModal.side()}>
      <Text weight="medium">{title}</Text>
      <EntryMergeChanges
        changes={mergeChanges(field.field, field.base, value)}
        context={{...context, wrap: 'full'}}
      />
    </section>
  )
}

interface EntryMergeValueProps {
  field: EntryMergeField
  context: CompactFieldContext
  value: unknown
}

function EntryMergeValue({field, context, value}: EntryMergeValueProps) {
  if (isEmptyValue(value))
    return (
      <span className={styles.EntryMergeModal.value({empty: true})}>Empty</span>
    )
  // Lists and objects can look the same on both sides, count what changed
  const hasParts = !field.simple || field.field instanceof RichTextField
  const summary =
    hasParts && changesSummary(mergeChanges(field.field, field.base, value))
  const hint = summary && (
    <span className={styles.EntryMergeModal.hint()}>{summary}</span>
  )
  const isLinks = Array.isArray(value) && value.every(isLink)
  if (hint && !isLinks && !(field.field instanceof RichTextField)) return hint
  return (
    <>
      <span className={styles.EntryMergeModal.value()}>
        {field.field ? (
          <CompactField
            field={field.field}
            value={value}
            {...context}
            wrap="clamp"
          />
        ) : (
          String(value)
        )}
      </span>
      {hint}
    </>
  )
}

function isLink(value: unknown) {
  return isRecord(value) && ('_entry' in value || '_url' in value)
}

/** Values the cards can not show in full or that hide what changed in them */
function canReview(field: EntryMergeField) {
  if (!field.simple || field.field instanceof RichTextField) return true
  return [field.yours, field.theirs].some(
    value =>
      Array.isArray(value) ||
      (typeof value === 'string' && value.length > 80) ||
      (isRecord(value) && !('_type' in value))
  )
}
