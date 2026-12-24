import {
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  RadioGroup,
  RadioGroupItem,
  Text,
  Timestamp
} from '#/components.js'
import styler from '@alinea/styler'
import {useState} from 'react'
import type {EntryMerge} from '../atoms/entryMerge.js'
import {equal, type MergeChoice, pathKey} from '../atoms/ReactiveNode.js'
import {IcRoundCheck, IcRoundSave} from '../icons.js'
import {EntryMergeDiff} from './EntryMergeDiff.js'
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

/** Choose which change to keep of each part both editors changed */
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
  // Nothing is chosen up front: either choice drops someone's change
  const [choices, setChoices] = useState<Record<string, MergeChoice>>({})
  const [discarding, setDiscarding] = useState(false)
  const {conflicts, merged, name, date} = merge
  const theirLabel = name ? `${name}'s` : 'Theirs'
  const context = {locale: merge.locale, links: merge.links}
  const left = conflicts.length - Object.keys(choices).length
  const chooseAll = (choice: MergeChoice) =>
    setChoices(
      Object.fromEntries(conflicts.map(({path}) => [pathKey(path), choice]))
    )
  return (
    <DashboardModalDialog
      label={`${name ?? 'Someone'} saved this page while you were editing`}
    >
      <DashboardModalContent>
        <div className={styles.EntryMergeModal.intro()}>
          <Text as="p" size="sm" color="muted">
            {date !== undefined && (
              <>
                Saved <Timestamp date={date} format="relative" />.{' '}
              </>
            )}
            You both changed these parts.
          </Text>
          {conflicts.length > 1 && (
            <div className={styles.EntryMergeModal.all()}>
              <Button
                variant="outline"
                size="sm"
                onClick={() => chooseAll('mine')}
              >
                Keep all mine
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => chooseAll('theirs')}
              >
                Keep all {name ? `${name}'s` : 'theirs'}
              </Button>
            </div>
          )}
        </div>
        <ul className={styles.EntryMergeModal.conflicts()}>
          {conflicts.map(conflict => {
            const key = pathKey(conflict.path)
            const label = conflict.labels.join(' › ')
            return (
              <li key={key} className={styles.EntryMergeModal.conflict()}>
                <Text weight="medium">{label}</Text>
                <RadioGroup
                  aria-label={label}
                  variant="card"
                  value={choices[key] ?? ''}
                  onValueChange={choice =>
                    setChoices(current => ({
                      ...current,
                      [key]: choice as MergeChoice
                    }))
                  }
                >
                  <RadioGroupItem
                    value="mine"
                    description={
                      <EntryMergeDiff
                        part={conflict}
                        base={conflict.base}
                        value={conflict.mine}
                        context={context}
                      />
                    }
                  >
                    Mine
                  </RadioGroupItem>
                  <RadioGroupItem
                    value="theirs"
                    description={
                      <EntryMergeDiff
                        part={conflict}
                        base={conflict.base}
                        value={conflict.theirs}
                        context={context}
                      />
                    }
                  >
                    {theirLabel}
                  </RadioGroupItem>
                </RadioGroup>
              </li>
            )
          })}
        </ul>
        {merged.length > 0 && (
          <Collapsible defaultOpen className={styles.EntryMergeModal.merged()}>
            <CollapsibleTrigger>
              Already merged: {merged.length}{' '}
              {merged.length === 1 ? 'change' : 'changes'}
              {name && ` by ${name}`}
            </CollapsibleTrigger>
            <CollapsibleContent>
              <ul className={styles.EntryMergeModal.changes()}>
                {merged.map((change, index) => {
                  // Another row of the same list
                  const continued = equal(
                    change.labels,
                    merged[index - 1]?.labels
                  )
                  return (
                    <li
                      key={pathKey(change.path)}
                      className={styles.EntryMergeModal.change({continued})}
                    >
                      <Text size="sm">
                        {!continued && change.labels.join(' › ')}
                      </Text>
                      <EntryMergeDiff
                        part={change}
                        base={change.base}
                        value={change.value}
                        context={context}
                      />
                    </li>
                  )
                })}
              </ul>
            </CollapsibleContent>
          </Collapsible>
        )}
      </DashboardModalContent>
      <DashboardModalFooter>
        {discarding ? (
          <>
            <Text size="sm">Everything you changed will be lost.</Text>
            <div className={styles.EntryMergeModal.actions()}>
              <Button variant="ghost" onClick={() => setDiscarding(false)}>
                Keep editing
              </Button>
              <Button color="destructive" onClick={onDiscard}>
                Discard
              </Button>
            </div>
          </>
        ) : (
          <>
            <Button variant="ghost" onClick={() => setDiscarding(true)}>
              Discard my changes
            </Button>
            <div className={styles.EntryMergeModal.actions()}>
              {left > 0 && (
                <Text size="sm" color="muted">
                  {left} left to choose
                </Text>
              )}
              <Button
                color="primary"
                icon={publish ? IcRoundCheck : IcRoundSave}
                disabled={left > 0}
                onClick={() => onApply(choices)}
              >
                {publish ? 'Apply and publish' : 'Apply and save draft'}
              </Button>
            </div>
          </>
        )}
      </DashboardModalFooter>
    </DashboardModalDialog>
  )
}
