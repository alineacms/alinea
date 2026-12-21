import {
  Alert,
  AlertActions,
  AlertDescription,
  AlertTitle,
  Button,
  Timestamp
} from '#/components.js'
import type {EntrySchedule, ScheduleAction} from '#/core/EntrySchedule.js'
import {useTransition} from 'react'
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
  publish: 'Publishing is scheduled',
  unpublish: 'Unpublishing is scheduled'
}

const failedTitles = {
  publish: 'Scheduled publishing failed',
  unpublish: 'Scheduled unpublishing failed'
}

const waitingTitles = {
  publish: 'Waiting to publish',
  unpublish: 'Waiting to unpublish'
}

/** How long the scheduled task can take to get to a schedule */
const graceTime = 5 * 60 * 1000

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
  const by = schedule.by?.name ? `, scheduled by ${schedule.by.name}` : ''
  const {error} = schedule
  const overdue = Date.parse(schedule.at) + graceTime < Date.now()
  const at = <Timestamp date={schedule.at} format="datetime" />
  return (
    <Alert
      variant={error || overdue ? 'warning' : 'default'}
      icon={error || overdue ? IcRoundWarning : IcRoundSchedule}
      role="status"
    >
      <AlertTitle>
        {(error ? failedTitles : overdue ? waitingTitles : titles)[action]}
      </AlertTitle>
      <AlertDescription>
        {error ? (
          <>
            {subject} was to be {verb} at {at}
            {by}, but it failed: {error.replace(/\.$/, '')}. It is tried again
            each time the scheduled task runs.
          </>
        ) : overdue ? (
          <>
            {subject} was to be {verb} at {at}
            {by}. It will be once the scheduled task runs.
          </>
        ) : (
          <>
            {subject} will be {verb} at {at}
            {by}.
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
