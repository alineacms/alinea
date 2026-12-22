import {
  Badge,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Icon,
  List,
  ListEmpty,
  ListItem,
  ListItemDescription,
  ListItemTitle,
  ListItemVisual,
  Sidebar,
  SidebarContent,
  SidebarHeader,
  Spinner,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Text,
  Timestamp
} from '#/components.js'
import {Revision} from '#/core/Connection.js'
import type {Entry, EntryStatus} from '#/core/Entry.js'
import {isFileType, isMediaLibrary} from '#/core/media/MediaTypes.js'
import type {Type} from '#/core/Type.js'
import {assert} from '#/core/util/Assert.js'
import {isRecord} from '#/core/util/Objects.js'
import {typeAtoms} from '#/dashboard/atoms/config.js'
import {localAtom} from '#/dashboard/atoms/core.js'
import {
  type EntrySidebarTab,
  entrySidebarTabAtom
} from '#/dashboard/atoms/dashboard.js'
import type {EntryAtoms, EntryLocaleAtoms} from '#/dashboard/atoms/entry.js'
import {policyAtom} from '#/dashboard/atoms/user.js'
import {hasAuditMetadata, type Metadata} from '#/field/metadata.js'
import {styler} from '@alinea/styler'
import {
  atom,
  type Getter,
  useAtom,
  useAtomValueRaw,
  useAtomValueRawSync,
  useSetAtom
} from 'jotai'
import {type ComponentType, type ReactNode} from 'react'
import {
  IcOutlineDrafts,
  IcRoundSchedule,
  IcRoundArchive,
  IcRoundEdit,
  IcRoundHistory,
  IcRoundVisibility,
  IcRoundVisibilityOff
} from '../icons.js'
import {EntryReferences} from './EntryReferences.js'
import css from './EntrySidebar.module.css'
import {EntrySidebarPreview} from './EntrySidebarPreview.js'
import {EntrySidebarToggle} from './EntrySidebarToggle.js'

const styles = styler(css)

export interface EntrySidebarProps {
  entry: EntryAtoms
  localeData: EntryLocaleAtoms
  selectedTab: EntrySidebarTab
  previousVersionsOpen: boolean
  /** The entry a preview component renders, loaded with the page */
  previewEntry?: Entry
  /** The preview shows if the draft is shared, its share loaded with the page */
  canShare?: boolean
  onOpenChange?: (isOpen: boolean) => void
}

export async function entrySidebar(
  get: Getter,
  entry: EntryAtoms,
  localeData: EntryLocaleAtoms,
  isOpen = true
): Promise<EntrySidebarProps | undefined> {
  const typeName = get(entry.type)
  const type = get(typeAtoms(typeName))
  if (get(localeData.untranslated)) return undefined
  const allowedTabs = entrySidebarTabs(type.type, Boolean(get(entry.preview)))
  const requestedTab = get(entrySidebarTabAtom)
  const selectedTab = allowedTabs.includes(requestedTab)
    ? requestedTab
    : allowedTabs[0]
  const previousVersionsOpen =
    selectedTab === 'history' ? get(entry.previousVersionsOpen) : false
  if (!isOpen) return {entry, localeData, selectedTab, previousVersionsOpen}
  let previewEntry: Entry | undefined
  let canShare = false
  switch (selectedTab) {
    case 'preview': {
      const preview = get(entry.preview)
      if (preview === true) void get(localeData.previewUrlReady)
      else if (preview) previewEntry = await get(localeData.previewEntryReady)
      canShare = await get(localeData.canShare)
      if (canShare) await get(localeData.shareReady)
      break
    }
    case 'history':
      if (!previousVersionsOpen) break
      // Local history is expanded by default, load it in place so navigation
      // does not wait for it
      if (get(localAtom)) void get(localeData.historyReady)
      else await get(localeData.historyReady)
      break
    case 'references':
      await get(entry.incomingReferencesReady)
      break
  }
  return {
    entry,
    localeData,
    selectedTab,
    previousVersionsOpen,
    previewEntry,
    canShare
  }
}

function entrySidebarTabs(
  type: Type,
  hasPreview: boolean
): Array<EntrySidebarTab> {
  if (isFileType(type)) return ['references']
  if (isMediaLibrary(type) || !hasPreview) return ['history', 'references']
  return ['preview', 'history', 'references']
}

export function EntrySidebar({
  entry,
  localeData,
  selectedTab,
  previousVersionsOpen,
  previewEntry,
  canShare,
  onOpenChange
}: EntrySidebarProps) {
  const typeName = useAtomValueRaw(entry.type)
  const type = useAtomValueRaw(typeAtoms(typeName)).type
  const setSelectedTab = useSetAtom(entrySidebarTabAtom)
  const isMediaFile = isFileType(type)
  const allowedTabs = entrySidebarTabs(
    type,
    Boolean(useAtomValueRaw(entry.preview))
  )
  const hasPreview = allowedTabs.includes('preview')
  return (
    <Sidebar side="right">
      <Tabs
        className={styles.EntrySidebar.tabs()}
        value={selectedTab}
        onValueChange={value => {
          const next = value as EntrySidebarTab
          if (allowedTabs.includes(next)) setSelectedTab(next)
        }}
      >
        <SidebarHeader>
          <TabsList aria-label="Entry sidebar">
            {hasPreview && <TabsTrigger value="preview">Preview</TabsTrigger>}
            {!isMediaFile && <TabsTrigger value="history">History</TabsTrigger>}
            <TabsTrigger value="references">References</TabsTrigger>
          </TabsList>
          {onOpenChange && (
            <EntrySidebarToggle isOpen={true} onOpenChange={onOpenChange} />
          )}
        </SidebarHeader>
        <SidebarContent className={styles.EntrySidebar.body()}>
          {hasPreview && (
            <TabsContent
              value="preview"
              className={styles.EntrySidebar.previewPanel()}
            >
              <EntrySidebarPreview
                canShare={canShare}
                entry={entry}
                localeData={localeData}
                previewEntry={previewEntry}
              />
            </TabsContent>
          )}
          {!isMediaFile && (
            <TabsContent
              value="history"
              className={styles.EntrySidebar.historyPanel()}
            >
              <EntrySidebarHistory
                entry={entry}
                localeData={localeData}
                previousVersionsOpen={previousVersionsOpen}
              />
            </TabsContent>
          )}
          <TabsContent
            value="references"
            className={styles.EntrySidebar.referencesPanel()}
          >
            <EntryReferences entry={entry} localeData={localeData} />
          </TabsContent>
        </SidebarContent>
      </Tabs>
    </Sidebar>
  )
}

interface EntrySidebarHistoryProps {
  entry: EntryAtoms
  localeData: EntryLocaleAtoms
  previousVersionsOpen: boolean
}

function EntrySidebarHistory({
  entry,
  localeData,
  previousVersionsOpen
}: EntrySidebarHistoryProps) {
  const statuses = useAtomValueRaw(localeData.availableStatuses)
  const setPreviousVersionsOpen = useSetAtom(entry.previousVersionsOpen)
  return (
    <div className={styles.EntrySidebar.history()}>
      <section className={styles.EntrySidebar.section()}>
        <Text asChild color="muted" weight="medium">
          <h2 className={styles.EntrySidebar.sectionTitle()}>
            Current versions
          </h2>
        </Text>
        <List aria-label="Current versions">
          {statuses.map(status => (
            <EntrySidebarStatusItem
              entry={entry}
              key={status}
              localeData={localeData}
              status={status}
            />
          ))}
        </List>
      </section>
      <section className={styles.EntrySidebar.section()}>
        <Collapsible
          key={entry.id}
          className={styles.EntrySidebar.disclosure()}
          open={previousVersionsOpen}
          onOpenChange={setPreviousVersionsOpen}
        >
          <CollapsibleTrigger
            className={styles.EntrySidebar.disclosureTrigger()}
          >
            Previous versions
          </CollapsibleTrigger>
          <CollapsibleContent className={styles.EntrySidebar.disclosurePanel()}>
            <EntrySidebarPreviousVersions localeData={localeData} />
          </CollapsibleContent>
        </Collapsible>
      </section>
    </div>
  )
}

interface EntrySidebarPreviousVersionsProps {
  localeData: EntryLocaleAtoms
}

function EntrySidebarPreviousVersions({
  localeData
}: EntrySidebarPreviousVersionsProps) {
  const [pending, history = []] = useAtomValueRawSync(localeData.historyState)
  if (pending && history.length === 0)
    return (
      <div className={styles.EntrySidebar.loading()}>
        <Spinner aria-label="Loading previous versions" />
      </div>
    )
  if (history.length === 0)
    return (
      <List aria-label="Previous versions" empty>
        <ListEmpty icon={IcRoundHistory} title="No history">
          No previous versions yet.
        </ListEmpty>
      </List>
    )
  return (
    <List aria-label="Previous versions">
      {history.map(revision => (
        <EntrySidebarRevisionItem
          key={`${revision.file}:${revision.ref}`}
          localeData={localeData}
          revision={revision}
        />
      ))}
    </List>
  )
}

interface EntrySidebarStatusItemProps {
  entry: EntryAtoms
  localeData: EntryLocaleAtoms
  status: EntryStatus
}

function EntrySidebarStatusItem({
  entry,
  localeData,
  status
}: EntrySidebarStatusItemProps) {
  const typeName = useAtomValueRaw(entry.type)
  const type = useAtomValueRaw(typeAtoms(typeName)).type
  const versions = useAtomValueRaw(localeData.versions)
  const policy = useAtomValueRaw(policyAtom)
  const schedules = useAtomValueRaw(localeData.schedules)
  const [selectedVersion, setSelectedVersion] = useAtom(
    localeData.selectedVersion
  )
  const activeVersion = Array.from(versions.values()).find(
    version => version.active
  )
  assert(activeVersion, `Entry "${entry.id}" has no active version`)
  const isEditing =
    activeVersion.status === status && policy.canUpdate(activeVersion)
  const selected =
    (selectedVersion === null && activeVersion.status === status) ||
    (selectedVersion?.type === 'status' && selectedVersion.status === status)
  const rowStatus = getStatusItemVersionStatus(status, activeVersion.main)
  const version = versions.get(status)
  const meta = hasAuditMetadata(type)
    ? formatMetadata(version?.data.metadata)
    : undefined
  const scheduleAction =
    status === 'draft' ? 'publish' : status === 'published' ? 'unpublish' : null
  const scheduled = scheduleAction && schedules[scheduleAction]
  return (
    <EntrySidebarVersionRow
      selected={selected}
      status={rowStatus}
      icon={getVersionStatusIcon(rowStatus)}
      title={formatStatus(status)}
      meta={meta}
      onClick={() => setSelectedVersion({type: 'status', status})}
    >
      {scheduled && (
        <Badge size="sm" icon={IcRoundSchedule}>
          {scheduleAction === 'publish' ? 'Publishes' : 'Unpublishes'}{' '}
          <Timestamp date={scheduled.at} format="relative" />
        </Badge>
      )}
      {isEditing && <Badge size="sm">Editing</Badge>}
    </EntrySidebarVersionRow>
  )
}

interface EntrySidebarRevisionItemProps {
  localeData: EntryLocaleAtoms
  revision: Revision
}

function EntrySidebarRevisionItem({
  localeData,
  revision
}: EntrySidebarRevisionItemProps) {
  const [selectedVersion, setSelectedVersion] = useAtom(
    localeData.selectedVersion
  )
  const selected =
    selectedVersion?.type === 'history' &&
    selectedVersion.ref === revision.ref &&
    selectedVersion.file === revision.file
  const revisionKind = getRevisionKind(revision)
  const user = revision.user?.name
  // Credited to who set the schedule, when a schedule carried it out
  const scheduled = revisionOperation.exec(revision.description ?? '')?.[1]
  const meta = !scheduled ? user : user ? `Scheduled by ${user}` : 'Scheduled'
  return (
    <EntrySidebarVersionRow
      selected={selected}
      status={revisionKind.status}
      icon={revisionKind.icon}
      title={<Timestamp date={revision.createdAt} />}
      meta={meta}
      onClick={() =>
        setSelectedVersion({
          type: 'history',
          file: revision.file,
          ref: revision.ref
        })
      }
    />
  )
}

export type EntrySidebarVersionStatus = EntryStatus | 'unpublished' | 'none'

export interface EntrySidebarVersionRowProps {
  selected?: boolean
  status?: EntrySidebarVersionStatus
  icon: ComponentType
  title: ReactNode
  meta: ReactNode
  children?: ReactNode
  onClick?: () => void
}

export function EntrySidebarVersionRow({
  selected = false,
  status = 'none',
  icon,
  title,
  meta,
  children,
  onClick
}: EntrySidebarVersionRowProps) {
  return (
    <ListItem
      data-status={status}
      leading={
        <ListItemVisual>
          <Icon icon={icon} />
        </ListItemVisual>
      }
      onClick={onClick}
      selected={selected}
      trailing={children}
    >
      <ListItemTitle>{title}</ListItemTitle>
      {meta && <ListItemDescription>{meta}</ListItemDescription>}
    </ListItem>
  )
}

interface EntrySidebarRevisionKind {
  icon: ComponentType
  status: EntrySidebarVersionStatus
}

function getStatusItemVersionStatus(
  status: EntryStatus,
  main?: boolean
): EntrySidebarVersionStatus {
  if (status === 'draft' && main === true) return 'unpublished'
  return status
}

function getVersionStatusIcon(status: EntrySidebarVersionStatus) {
  switch (status) {
    case 'published':
      return IcRoundVisibility
    case 'unpublished':
      return IcRoundVisibilityOff
    case 'archived':
      return IcRoundArchive
    default:
      return IcRoundEdit
  }
}

function getRevisionKind(revision: Revision): EntrySidebarRevisionKind {
  const status = revisionStatus(revision.description)
  const icon =
    status === 'none' ? IcOutlineDrafts : getVersionStatusIcon(status)
  return {icon, status}
}

// Commit messages start with the operation, eg. "(publish) Title", or
// "(scheduled publish) Title" when a schedule carried it out and
// "(scheduled publish failed) Title" when it recorded why that failed
const revisionOperation = /^\((scheduled )?(\w+)( failed)?\)/

export function revisionStatus(description = ''): EntrySidebarVersionStatus {
  const operation = revisionOperation.exec(description)
  if (operation?.[3]) return 'none'
  switch (operation?.[2]) {
    case 'publish':
      return 'published'
    case 'unpublish':
      return 'unpublished'
    case 'archive':
      return 'archived'
    default:
      return 'none'
  }
}

function formatStatus(status: EntryStatus) {
  return status[0].toUpperCase() + status.slice(1)
}

function formatMetadata(metadata: unknown) {
  if (!isMetadata(metadata) || typeof metadata.updatedAt !== 'number') {
    return undefined
  }
  const updatedAt = (
    <Timestamp date={metadata.updatedAt * 1000} format="relative" />
  )
  const updatedBy = metadata.updatedBy.name
  if (!updatedBy) return updatedAt
  return (
    <>
      {updatedBy} · {updatedAt}
    </>
  )
}

function isMetadata(value: unknown): value is Metadata {
  if (!isRecord(value)) return false
  const updatedBy = value.updatedBy
  return (
    (typeof value.updatedAt === 'number' || value.updatedAt === null) &&
    isRecord(updatedBy) &&
    typeof updatedBy.name === 'string' &&
    typeof updatedBy.email === 'string'
  )
}
