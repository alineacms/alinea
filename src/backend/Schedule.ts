import {Entry} from '#/core/Entry.js'
import {
  EntrySchedule,
  type ScheduleAction,
  type ScheduledChange
} from '#/core/EntrySchedule.js'
import type {Graph} from '#/core/Graph.js'
import type {Mutation} from '#/core/db/Mutation.js'
import type {User} from '#/core/User.js'

/**
 * A due change, committed on its own so one that fails does not hold up the
 * others, and credited to who scheduled it
 */
export interface ScheduledCommit {
  user: User
  change: ScheduledChange
  mutation: Mutation
}

/** Credited for schedules that don't name who set them */
export const scheduleUser: User = {
  sub: 'alinea:schedule',
  name: 'Scheduled publishing'
}

const select = {
  id: Entry.id,
  locale: Entry.locale,
  title: Entry.title,
  publishAt: Entry.publishAt,
  unpublishAt: Entry.unpublishAt
}

/**
 * The scheduled changes that are due, one commit each. Publishing comes
 * first: a draft and its unpublish can both be due.
 */
export async function dueSchedules(
  graph: Graph,
  now = Date.now()
): Promise<Array<ScheduledCommit>> {
  // Times are stored as ISO strings in UTC, which order as text
  const due = new Date(now).toISOString()
  const [drafts, published] = await Promise.all([
    graph.find({
      status: 'all',
      versionStatus: {in: ['draft']},
      filter: {_publishAt: {has: {at: {lte: due}}}},
      select
    }),
    graph.find({
      status: 'all',
      versionStatus: {in: ['published']},
      filter: {_unpublishAt: {has: {at: {lte: due}}}},
      select
    })
  ])
  const commits = Array<ScheduledCommit>()
  function add(
    row: (typeof drafts)[number],
    action: ScheduleAction,
    value: unknown
  ) {
    const schedule = EntrySchedule.parse(value)
    if (!schedule || !EntrySchedule.isDue(schedule, now)) return
    const {by} = schedule
    const user = by
      ? {sub: by.email, name: by.name, email: by.email}
      : scheduleUser
    const {id, locale, title} = row
    commits.push({
      user,
      change: {id, locale, title, action, at: schedule.at},
      mutation:
        action === 'publish'
          ? {op: 'publish', id, locale, status: 'draft', scheduled: true}
          : {op: 'unpublish', id, locale, scheduled: true}
    })
  }
  for (const row of drafts) add(row, 'publish', row.publishAt)
  for (const row of published) add(row, 'unpublish', row.unpublishAt)
  return commits
}
