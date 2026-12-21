import {
  Alert,
  AlertActions,
  AlertDescription,
  AlertTitle,
  Button,
  Timestamp
} from '#/components.js'
import type {EntrySchedule, ScheduleAction} from '#/core/EntrySchedule.js'
import {useSetAtom} from 'jotai'
import {useEffect, useState, useTransition} from 'react'
import {syncAtom} from '../atoms/graph.js'
import {IcRoundSchedule, IcRoundWarning} from '../icons.js'

export interface EntryScheduleNoticeProps {
  action: ScheduleAction
  schedule: EntrySchedule
  /** Whether the user can change the schedule */
  editable: boolean
  /** Open the schedule dialog to change it */
  onChange(action: ScheduleAction): Promise<void>
  onCancel(action: ScheduleAction): Promise<void>
}

const titles = {
  scheduled: {
    publish: 'Publishing is scheduled',
    unpublish: 'Unpublishing is scheduled'
  },
  due: {publish: 'Publishing…', unpublish: 'Unpublishing…'},
  failed: {
    publish: 'Scheduled publishing failed',
    unpublish: 'Scheduled unpublishing failed'
  }
}

/** How often to look for the change once a schedule is due */
const dueSyncInterval = 10_000

/** Tells when a version changes status on its own, to change or cancel it */
export function EntryScheduleNotice({
  action,
  schedule,
  editable,
  onChange,
  onCancel
}: EntryScheduleNoticeProps) {
  const [isCancelling, startCancel] = useTransition()
  const [isOpening, startOpen] = useTransition()
  const isPending = isCancelling || isOpening
  const subject = action === 'publish' ? 'The draft' : 'This entry'
  const verb = action === 'publish' ? 'published' : 'unpublished'
  const by = schedule.by?.name && ` by ${schedule.by.name}`
  const {error} = schedule
  const due = useDue(schedule.at)
  const sync = useSetAtom(syncAtom)
  useEffect(() => {
    if (!due || error) return
    const interval = setInterval(() => void sync(), dueSyncInterval)
    return () => clearInterval(interval)
  }, [due, error, sync])
  const at = <Timestamp date={schedule.at} format="datetime" />
  return (
    <Alert
      variant={error ? 'warning' : 'default'}
      icon={error ? IcRoundWarning : IcRoundSchedule}
      role="status"
    >
      <AlertTitle>
        {titles[error ? 'failed' : due ? 'due' : 'scheduled'][action]}
      </AlertTitle>
      <AlertDescription>
        {error ? (
          <>
            {subject} was to be {verb} at {at}
            {by && `, scheduled${by}`}, but it failed:{' '}
            {error.replace(/\.$/, '')}. It is tried again each time the
            scheduled task runs.
          </>
        ) : due ? (
          <>
            {subject} will be {verb} the next time the scheduled task runs. It
            was set for {at}
            {by}.
          </>
        ) : (
          <>
            {subject} will be {verb} at {at}
            {by && `, scheduled${by}`}.
          </>
        )}
      </AlertDescription>
      {editable && (
        <AlertActions>
          <Button
            size="sm"
            variant="ghost"
            disabled={isPending}
            loading={isCancelling}
            onClick={() => startCancel(() => onCancel(action))}
          >
            Cancel schedule
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={isPending}
            loading={isOpening}
            onClick={() => startOpen(() => onChange(action))}
          >
            Change
          </Button>
        </AlertActions>
      )}
    </Alert>
  )
}

/** Whether the time of a schedule has passed, updated when it does */
function useDue(at: string) {
  const time = Date.parse(at)
  const [due, setDue] = useState(() => time <= Date.now())
  useEffect(() => {
    const delay = time - Date.now()
    setDue(delay <= 0)
    // setTimeout cannot wait longer than about 24 days
    if (delay <= 0 || delay > 2 ** 31 - 1) return
    const timer = setTimeout(() => setDue(true), delay)
    return () => clearTimeout(timer)
  }, [time])
  return due
}
