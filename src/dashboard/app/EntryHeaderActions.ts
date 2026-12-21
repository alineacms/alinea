import type {EntryStatus} from '#/core/Entry.js'

interface EntryHeaderAccess {
  archive: boolean
  delete: boolean
  publish: boolean
  update: boolean
  upload: boolean
}

export interface EntryHeaderActionState {
  access: EntryHeaderAccess
  activeStatus: EntryStatus
  canDelete: boolean
  /** The entry can be moved to another parent */
  canMove: boolean
  canPublishParents: boolean
  draftsEnabled: boolean
  isDirty: boolean
  isMediaFile: boolean
  isMediaLibrary: boolean
  isParentUnpublished: boolean
  isRevision: boolean
  isUnpublished: boolean
  untranslated: boolean
}

export interface EntryHeaderPrimaryActionState {
  access: Pick<EntryHeaderAccess, 'publish' | 'update'>
  activeStatus: EntryStatus
  canPublishParents: boolean
  canSaveDraft: boolean
  isDirty: boolean
  isRevision: boolean
  parentNeedsTranslation: boolean
  untranslated: boolean
}

export interface EntryDirtyActions {
  publish: boolean
  saveDraft: boolean
}

export interface EntryHeaderPrimaryActions {
  createDraft: boolean
  dirty: EntryDirtyActions | undefined
  publishDraft: boolean
  saveTranslation: boolean
}

export interface EntryHeaderActions {
  archive: boolean
  delete: boolean
  move: boolean
  publish: boolean
  removeDraft: boolean
  replace: boolean
  unpublish: boolean
}

export interface EntryScheduleActionState extends Omit<
  EntryHeaderActionState,
  'canDelete' | 'canMove' | 'isParentUnpublished' | 'isUnpublished'
> {
  /** The entry has a published version in the language shown */
  hasPublishedVersion: boolean
  /** See Config.enableScheduling */
  schedulingEnabled: boolean
}

/** Which versions can be scheduled to publish or unpublish */
export interface EntryScheduleActions {
  publish: boolean
  unpublish: boolean
}

export function entryScheduleActions({
  access,
  activeStatus,
  canPublishParents,
  draftsEnabled,
  hasPublishedVersion,
  isDirty,
  isMediaFile,
  isMediaLibrary,
  isRevision,
  schedulingEnabled,
  untranslated
}: EntryScheduleActionState): EntryScheduleActions {
  const available =
    schedulingEnabled &&
    access.publish &&
    draftsEnabled &&
    !isRevision &&
    !isDirty &&
    !untranslated &&
    !isMediaFile &&
    !isMediaLibrary
  return {
    publish: available && activeStatus === 'draft' && canPublishParents,
    unpublish: available && hasPublishedVersion
  }
}

export function entryDirtyActions(
  canPublish: boolean,
  canSaveDraft: boolean
): EntryDirtyActions {
  return {publish: canPublish, saveDraft: canSaveDraft}
}

export function entryHeaderPrimaryActions({
  access,
  activeStatus,
  canPublishParents,
  canSaveDraft,
  isDirty,
  isRevision,
  parentNeedsTranslation,
  untranslated
}: EntryHeaderPrimaryActionState): EntryHeaderPrimaryActions {
  const actions: EntryHeaderPrimaryActions = {
    createDraft: false,
    dirty: undefined,
    publishDraft: false,
    saveTranslation: false
  }
  if (isRevision) {
    actions.createDraft = canSaveDraft
    return actions
  }
  if (untranslated) {
    actions.saveTranslation = !parentNeedsTranslation && access.update
    return actions
  }
  if (isDirty) {
    actions.dirty = entryDirtyActions(access.publish, canSaveDraft)
    return actions
  }
  if (activeStatus === 'draft' && canPublishParents && access.publish)
    actions.publishDraft = true
  return actions
}

export function entryHeaderActions({
  access,
  activeStatus,
  canDelete,
  canMove,
  canPublishParents,
  draftsEnabled,
  isDirty,
  isMediaFile,
  isMediaLibrary,
  isParentUnpublished,
  isRevision,
  isUnpublished,
  untranslated
}: EntryHeaderActionState): EntryHeaderActions {
  const actions: EntryHeaderActions = {
    archive: false,
    delete: false,
    move: false,
    publish: false,
    removeDraft: false,
    replace: false,
    unpublish: false
  }
  if (isRevision || isDirty) return actions
  // The delete dialog shows what links to the entry and picks its languages,
  // those it exists in when it is not translated in the one shown
  actions.delete = canDelete && access.delete
  if (untranslated) return actions
  actions.move = canMove

  if (activeStatus === 'draft') {
    if (!isUnpublished) actions.removeDraft = access.update
    // Below an unpublished parent it is deleted rather than archived
    else if (!isParentUnpublished) actions.archive = access.archive
    return actions
  }

  if (activeStatus === 'published') {
    if (isMediaFile) {
      actions.replace = access.update && access.upload
      return actions
    }

    actions.unpublish = !isMediaLibrary && draftsEnabled && access.publish
    actions.archive = canDelete && access.archive
    return actions
  }

  actions.publish = canPublishParents && access.publish
  return actions
}
