import type {EntryAuditUser, EntryStatus} from '../Entry.js'
import type {ScheduleAction} from '../EntrySchedule.js'

export type Mutation =
  | CreateMutation
  | UpdateMutation
  | RemoveMutation
  | MoveMutation
  | PublishMutation
  | UnpublishMutation
  | ArchiveMutation
  | ScheduleMutation
  | UploadFileMutation
  | RemoveFileMutation

export interface CreateMutation {
  op: 'create'
  type: string
  locale: string | null
  data: Record<string, unknown>
  parentId?: string | null
  id?: string
  insertOrder?: 'first' | 'last'
  status?: 'draft' | 'archived' | 'published'
  overwrite?: boolean
  fromSeed?: string
  root?: string
  workspace?: string
  /** The file hash of the version the edit started from, saving fails with
   * an EntryConflictError when another version was saved meanwhile */
  base?: string
}

export interface UpdateMutation {
  op: 'update'
  id: string
  locale: string | null
  status: EntryStatus
  set: Record<string, unknown>
  /** See CreateMutation.base */
  base?: string
}

export interface RemoveMutation {
  op: 'remove'
  id: string
  locale?: string | null
  status?: 'draft' | 'archived' | 'published'
}

export interface PublishMutation {
  op: 'publish'
  id: string
  locale: string | null
  status: 'draft' | 'archived'
  /** See CreateMutation.base */
  base?: string
  /** Carries out the schedule of the draft, see `EntrySchedule` */
  scheduled?: boolean
}

export interface UnpublishMutation {
  op: 'unpublish'
  id: string
  locale: string | null
  /** Carries out the schedule of the published version */
  scheduled?: boolean
}

/**
 * Sets when the draft is published or the published version is unpublished,
 * or clears it with `at: null`
 */
export interface ScheduleMutation {
  op: 'schedule'
  id: string
  locale: string | null
  action: ScheduleAction
  /** ISO date and time */
  at: string | null
  /** Who schedules it, the handler sets the user who commits */
  by?: EntryAuditUser
  /**
   * Set by the scheduled task when carrying out the schedule at `at` failed,
   * to record why on it
   */
  error?: string
}

export interface ArchiveMutation {
  op: 'archive'
  id: string
  locale: string | null
}

export interface MoveMutation {
  op: 'move'
  id: string
  target: string
  dropPosition: 'after' | 'before' | 'on'
  targetType?: 'entry' | 'root'
}

export interface UploadFileMutation {
  op: 'uploadFile'
  url: string
  location: string
}

export interface RemoveFileMutation {
  op: 'removeFile'
  location: string
}
