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
import {IcRoundSchedule} from '../icons.js'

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
  return (
    <Alert icon={IcRoundSchedule} role="status">
      <AlertTitle>{titles[action]}</AlertTitle>
      <AlertDescription>
        {subject} will be {verb} at{' '}
        <Timestamp date={schedule.at} format="datetime" />
        {schedule.by?.name ? `, scheduled by ${schedule.by.name}` : ''}.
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
