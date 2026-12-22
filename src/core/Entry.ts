import type {EntrySchedule} from './EntrySchedule.js'
import {Expr} from './Expr.js'

export type EntryStatus = 'draft' | 'published' | 'archived'
export const entryStatuses = Array<EntryStatus>(
  'draft',
  'published',
  'archived'
)
export const ALT_STATUS: Array<EntryStatus> = ['draft', 'archived']

export interface Entry<Data extends object = Record<string, unknown>> {
  id: string
  /** Physical authored version before status inheritance is applied. */
  versionStatus?: EntryStatus
  status: EntryStatus
  title: string
  type: string
  seeded: string | null
  workspace: string
  root: string
  level: number
  filePath: string
  parentDir: string
  childrenDir: string
  index: string
  parentId: string | null
  parents: Array<string>
  locale: string | null
  rowHash: string
  active: boolean
  main: boolean
  path: string
  fileHash: string
  url: string
  data: Data
  searchableText: string
}

export interface EntryAlias {
  url: string
}

export interface EntryAuditUser {
  email: string
  name: string
}

export const Entry = {
  id: new Expr<string>({type: 'entryField', name: 'id'}),
  versionStatus: new Expr<EntryStatus>({
    type: 'entryField',
    name: 'versionStatus'
  }),
  status: new Expr<EntryStatus>({type: 'entryField', name: 'status'}),
  title: new Expr<string>({type: 'entryField', name: 'title'}),
  type: new Expr<string>({type: 'entryField', name: 'type'}),
  seeded: new Expr<string | null>({type: 'entryField', name: 'seeded'}),
  workspace: new Expr<string>({type: 'entryField', name: 'workspace'}),
  root: new Expr<string>({type: 'entryField', name: 'root'}),
  level: new Expr<number>({type: 'entryField', name: 'level'}),
  filePath: new Expr<string>({type: 'entryField', name: 'filePath'}),
  parentDir: new Expr<string>({type: 'entryField', name: 'parentDir'}),
  childrenDir: new Expr<string>({type: 'entryField', name: 'childrenDir'}),
  index: new Expr<string>({type: 'entryField', name: 'index'}),
  parentId: new Expr<string | null>({type: 'entryField', name: 'parentId'}),
  parents: new Expr<Array<string>>({type: 'entryField', name: 'parents'}),
  locale: new Expr<string | null>({type: 'entryField', name: 'locale'}),
  rowHash: new Expr<string>({type: 'entryField', name: 'rowHash'}),
  active: new Expr<boolean>({type: 'entryField', name: 'active'}),
  main: new Expr<boolean>({type: 'entryField', name: 'main'}),
  path: new Expr<string>({type: 'entryField', name: 'path'}),
  fileHash: new Expr<string>({type: 'entryField', name: 'fileHash'}),
  url: new Expr<string>({type: 'entryField', name: 'url'}),
  aliases: new Expr<Array<EntryAlias>>({
    type: 'entryField',
    name: 'aliases',
    path: ['metadata']
  }),
  createdAt: new Expr<number | null>({
    type: 'entryField',
    name: 'createdAt',
    path: ['metadata']
  }),
  createdBy: new Expr<EntryAuditUser | null>({
    type: 'entryField',
    name: 'createdBy',
    path: ['metadata']
  }),
  updatedAt: new Expr<number | null>({
    type: 'entryField',
    name: 'updatedAt',
    path: ['metadata']
  }),
  updatedBy: new Expr<EntryAuditUser | null>({
    type: 'entryField',
    name: 'updatedBy',
    path: ['metadata']
  }),
  /** When the draft is published, see `EntrySchedule` */
  publishAt: new Expr<EntrySchedule | null>({
    type: 'entryField',
    name: '_publishAt',
    path: []
  }),
  /** When the published version is unpublished, see `EntrySchedule` */
  unpublishAt: new Expr<EntrySchedule | null>({
    type: 'entryField',
    name: '_unpublishAt',
    path: []
  }),
  data: new Expr<Record<string, any>>({type: 'entryField', name: 'data'}),
  searchableText: new Expr<string>({type: 'entryField', name: 'searchableText'})
}
