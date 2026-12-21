import type {EntryAuditUser} from './Entry.js'
import {isRecord} from './util/Objects.js'

/**
 * When a version of an entry changes status on its own: a draft is published,
 * a published version is unpublished. Stored in the version's file, see
 * `EntrySchedule.keys`, and carried out by calling the handler with the
 * `schedule` action, eg. from a cron job.
 */
export interface EntrySchedule {
  /** ISO date and time, in UTC */
  at: string
  /** Who scheduled it, credited in the commit that carries it out */
  by?: EntryAuditUser
  /** Why carrying it out failed, it is tried again on each run */
  error?: string
}

export type ScheduleAction = 'publish' | 'unpublish'

/** A version whose scheduled publish or unpublish was due */
export interface ScheduledChange {
  id: string
  locale: string | null
  title: string
  action: ScheduleAction
  at: string
}

export interface FailedScheduledChange extends ScheduledChange {
  error: string
}

/** One run of the scheduled task, see `HandleAction.Schedule` */
export interface ScheduleRun {
  /** ISO date and time */
  ranAt: string
  done: Array<ScheduledChange>
  failed: Array<FailedScheduledChange>
}

/** Whether the backend keeps a log of runs, and how the last one went */
export interface ScheduleStatus {
  logged: boolean
  lastRun?: {
    /** ISO date and time */
    ranAt: string
    /** How many changes failed */
    failed: number
  }
}

export namespace EntrySchedule {
  /** The key of each schedule in the json file of an entry version */
  export const keys = {
    publish: '_publishAt',
    unpublish: '_unpublishAt'
  } as const satisfies Record<ScheduleAction, string>

  /** The version status a schedule action applies to */
  export const versionStatus = {
    publish: 'draft',
    unpublish: 'published'
  } as const satisfies Record<ScheduleAction, string>

  /** A schedule read from stored data, if it is valid */
  export function read(
    data: Record<string, unknown>,
    action: ScheduleAction
  ): EntrySchedule | undefined {
    return parse(data[keys[action]])
  }

  export function parse(value: unknown): EntrySchedule | undefined {
    if (!isRecord(value) || typeof value.at !== 'string') return undefined
    if (Number.isNaN(Date.parse(value.at))) return undefined
    const by = value.by
    const user =
      isRecord(by) &&
      typeof by.name === 'string' &&
      typeof by.email === 'string'
        ? {name: by.name, email: by.email}
        : undefined
    const error = typeof value.error === 'string' ? value.error : undefined
    return {
      at: value.at,
      ...(user ? {by: user} : {}),
      ...(error ? {error} : {})
    }
  }

  /** Data without any schedule: schedules are only set with `schedule` */
  export function strip(
    data: Record<string, unknown>
  ): Record<string, unknown> {
    if (!(keys.publish in data) && !(keys.unpublish in data)) return data
    const {[keys.publish]: _, [keys.unpublish]: __, ...rest} = data
    return rest
  }

  /** Whether the time of a schedule has come */
  export function isDue(schedule: EntrySchedule, now = Date.now()): boolean {
    return Date.parse(schedule.at) <= now
  }
}
