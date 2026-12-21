import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  DatePicker,
  Link,
  Text,
  TimeField,
  Timestamp
} from '#/components.js'
import type {
  EntrySchedule,
  ScheduleAction,
  ScheduleStatus
} from '#/core/EntrySchedule.js'
import type {EntryScheduling} from '../atoms/entry.js'
import {IcRoundWarning} from '../icons.js'
import {styler} from '@alinea/styler'
import {useState, useTransition} from 'react'
import css from './EntryScheduleDialog.module.css'
import {
  DashboardModal,
  DashboardModalContent,
  DashboardModalDialog,
  DashboardModalFooter
} from './ui/DashboardModal.js'

const styles = styler(css)

export interface EntryScheduleDialogProps {
  /** What to schedule, the dialog is closed without it */
  scheduling?: EntryScheduling
  /** The schedule that is set now, which the dialog changes */
  current?: EntrySchedule
  onClose(): void
  onSchedule(action: ScheduleAction, at: Date): Promise<void>
}

const labels = {
  publish: {title: 'Schedule publish', verb: 'published'},
  unpublish: {title: 'Schedule unpublish', verb: 'unpublished'}
}

function pad(value: number) {
  return String(value).padStart(2, '0')
}

/** The date and time a date picker and time field show, in local time */
function localParts(date: Date) {
  return {
    date: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
    time: `${pad(date.getHours())}:${pad(date.getMinutes())}`
  }
}

const docsUrl = 'https://alineacms.com/docs/guides/scheduled-publishing'
/** The task should run every few minutes, warn when it has not for longer */
const staleAfter = 15 * 60 * 1000

/** Why schedules might not be carried out, if the backend can tell */
function taskProblem(status: ScheduleStatus | undefined, now: number) {
  if (!status?.logged) return undefined
  const {lastRun} = status
  if (!lastRun)
    return {title: 'The scheduled task has not run yet', ranAt: undefined}
  if (now - Date.parse(lastRun.ranAt) > staleAfter)
    return {
      title: 'The scheduled task has not run lately',
      ranAt: lastRun.ranAt
    }
  if (lastRun.failed > 0)
    return {
      title: 'The scheduled task failed the last time it ran',
      ranAt: lastRun.ranAt
    }
  return undefined
}

/** The next whole hour, at least a few minutes away */
function defaultDate() {
  const date = new Date(Date.now() + 5 * 60 * 1000)
  date.setHours(date.getHours() + 1, 0, 0, 0)
  return date
}

export function EntryScheduleDialog({
  scheduling,
  current,
  onClose,
  onSchedule
}: EntryScheduleDialogProps) {
  return (
    <DashboardModal
      open={Boolean(scheduling)}
      onOpenChange={isOpen => {
        if (!isOpen) onClose()
      }}
    >
      {scheduling && (
        <EntryScheduleForm
          // Starts over from the current schedule each time it opens
          key={`${scheduling.action}:${current?.at}`}
          action={scheduling.action}
          status={scheduling.status}
          current={current}
          onClose={onClose}
          onSchedule={onSchedule}
        />
      )}
    </DashboardModal>
  )
}

interface EntryScheduleFormProps {
  action: ScheduleAction
  status?: ScheduleStatus
  current?: EntrySchedule
  onClose(): void
  onSchedule(action: ScheduleAction, at: Date): Promise<void>
}

function EntryScheduleForm({
  action,
  status,
  current,
  onClose,
  onSchedule
}: EntryScheduleFormProps) {
  const [openedAt] = useState(Date.now)
  const problem = taskProblem(status, openedAt)
  // A time that has passed can't be kept, start from a new one
  const upcoming = current && Date.parse(current.at) > Date.now()
  const initial = localParts(upcoming ? new Date(current.at) : defaultDate())
  const [date, setDate] = useState<string | null>(initial.date)
  const [time, setTime] = useState<string | null>(initial.time)
  const [error, setError] = useState<string>()
  const [isPending, startTransition] = useTransition()
  const at = date && time ? new Date(`${date}T${time}`) : undefined
  const inPast = at !== undefined && at.getTime() <= Date.now()
  const label = labels[action]

  function schedule() {
    if (!at || inPast) return
    setError(undefined)
    startTransition(async () => {
      try {
        await onSchedule(action, at)
        onClose()
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause))
      }
    })
  }

  return (
    <DashboardModalDialog label={label.title}>
      <DashboardModalContent>
        <Text as="p">
          Choose when this entry is {label.verb}. It happens the first time the
          scheduled task runs after this time.
        </Text>
        {problem && (
          <Alert
            variant="warning"
            icon={IcRoundWarning}
            className={styles.EntryScheduleDialog.warning()}
          >
            <AlertTitle>{problem.title}</AlertTitle>
            <AlertDescription>
              {problem.ranAt && (
                <>
                  It last ran at{' '}
                  <Timestamp date={problem.ranAt} format="datetime" />.{' '}
                </>
              )}
              Nothing is published or unpublished at its time until it runs.{' '}
              <Link href={docsUrl} target="_blank" rel="noreferrer">
                Set up the scheduled task
              </Link>
            </AlertDescription>
          </Alert>
        )}
        <div className={styles.EntryScheduleDialog.fields()}>
          <DatePicker
            label="Date"
            value={date}
            onValueChange={setDate}
            error={inPast ? 'Choose a time in the future' : undefined}
            required
          />
          <TimeField
            label="Time"
            value={time}
            onValueChange={setTime}
            required
          />
        </div>
        {error && (
          <Text as="p" className={styles.EntryScheduleDialog.error()}>
            {error}
          </Text>
        )}
      </DashboardModalContent>
      <DashboardModalFooter>
        <Button variant="ghost" disabled={isPending} onClick={onClose}>
          Cancel
        </Button>
        <Button
          color="primary"
          disabled={!at || inPast || isPending}
          loading={isPending}
          onClick={schedule}
        >
          Schedule
        </Button>
      </DashboardModalFooter>
    </DashboardModalDialog>
  )
}
