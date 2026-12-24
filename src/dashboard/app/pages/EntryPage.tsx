import {
  Alert,
  AlertActions,
  AlertDescription,
  Button,
  Code,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Icon,
  Page as PageLayout,
  PageContent,
  Tooltip,
  TooltipContent,
  TooltipTrigger
} from '#/components.js'
import type {Entry} from '#/core/Entry.js'
import {isFileType, isMediaLibrary} from '#/core/media/MediaTypes.js'
import {assert} from '#/core/util/Assert.js'
import {typeAtoms} from '#/dashboard/atoms/config.js'
import {configAtom} from '#/dashboard/atoms/core.js'
import {entrySidebarOpen} from '#/dashboard/atoms/dashboard.js'
import type {ExplorerReadyPage} from '#/dashboard/atoms/explorer.js'
import {
  entryAtoms,
  MissingEntryError,
  type EntryAtoms,
  type EntryLocaleAtoms
} from '#/dashboard/atoms/entry.js'
import type {ResolvedEditorImage} from '#/dashboard/atoms/editor.js'
import {
  Page,
  page,
  routeAtom,
  routeBlockAtom,
  routeGuardAtom
} from '#/dashboard/atoms/nav.js'
import type {ReactiveNode} from '#/dashboard/atoms/ReactiveNode.js'
import {rootAtoms, type RootAtoms} from '#/dashboard/atoms/root.js'
import {submissionAtom} from '#/dashboard/atoms/submissions.js'
import {policyAtom} from '#/dashboard/atoms/user.js'
import {hasUncommittedAtom} from '#/dashboard/atoms/activity.js'
import {openEditsAtom} from '#/dashboard/atoms/version.js'
import {styler} from '@alinea/styler'
import {useAtom, useAtomValueRaw, useSetAtom} from 'jotai'
import {useEffect, useLayoutEffect, useRef} from 'react'
import {EntryScope} from '../../hooks.js'
import {
  IcBaselineErrorOutline,
  IcOutlineViewList,
  IcRoundEdit,
  IcRoundCheck,
  IcRoundSave
} from '../../icons.js'
import {FileEditor} from './../editor/FileEditor.js'
import {CreateEntryButton} from './../DashboardLayout.js'
import {EntryFields} from './../EntryFields.js'
import {NodeEditor} from './../NodeEditor.js'
import {entryForm} from '../EntryForm.js'
import {EntryHeader} from './../EntryHeader.js'
import {entryDirtyActions} from './../EntryHeaderActions.js'
import {
  EntrySidebar,
  entrySidebar,
  type EntrySidebarProps
} from './../EntrySidebar.js'
import {EntryScheduleNotice} from '../EntryScheduleNotice.js'
import {EntryTranslationBanner} from './../EntryTranslationBanner.js'
import {Explorer} from './../Explorer.js'
import {BlockSheetProvider} from '../BlockSheet.js'
import {EntryEditorLayout} from '../EntryEditorLayout.js'
import {
  DashboardModal,
  DashboardModalContent,
  DashboardModalDialog,
  DashboardModalFooter
} from './../ui/DashboardModal.js'
import css from './EntryPage.module.css'

const styles = styler(css)

export const entryPage = page(async (page, get) => {
  assert(page.entry, 'Entry id expected')
  try {
    const entry = await get(entryAtoms(page.entry))
    const localeData = entry.locales(page.locale)
    const type = get(typeAtoms(get(entry.type)))
    const view = page.view ?? get(entry.view)
    const selectedEntry = await get(localeData.selectedEntry)
    if (view === 'overview') {
      const root = rootAtoms(get(entry.workspace), get(entry.root))
      const explorerPage = await get(root.children(entry.id).pageReady)
      return (
        <EntryOverview
          entry={entry}
          explorerPage={explorerPage}
          page={page}
          root={root}
          selectedEntry={selectedEntry}
        />
      )
    }
    const selectedNode = await get(localeData.selectedNode)
    const editNode = await get(localeData.editNode)
    // A link to a submission opens its sheet with it
    if (page.submission) await get(submissionAtom(entry.id, page.submission))
    const richTextImages = await get(localeData.richTextImages)
    const parentNeedsTranslation = await get(localeData.parentNeedsTranslation)
    const sourceLocale = get(localeData.translationSourceLocale)
    const copyTranslationSource = get(localeData.copyTranslationSource)
    const isSidebarOpen = get(entrySidebarOpen(Boolean(get(entry.preview))))
    const sidebar = await entrySidebar(get, entry, localeData, isSidebarOpen)
    return (
      <EntryEditorContent
        entry={entry}
        copyTranslationSource={copyTranslationSource}
        isSidebarOpen={Boolean(sidebar && isSidebarOpen)}
        localeData={localeData}
        node={selectedNode}
        editNode={editNode}
        page={page}
        parentNeedsTranslation={parentNeedsTranslation}
        richTextImages={richTextImages}
        selectedEntry={selectedEntry}
        sidebar={sidebar}
        sourceLocale={sourceLocale}
      />
    )
  } catch (error) {
    if (!(error instanceof MissingEntryError)) throw error
    return <MissingEntry page={page} />
  }
})

interface MissingEntryProps {
  page: Page
}

function MissingEntry({page}: MissingEntryProps) {
  assert(page.workspace && page.root && page.entry)
  const root = useAtomValueRaw(rootAtoms(page.workspace, page.root).data)
  const setRoute = useSetAtom(routeAtom)
  return (
    <NotFoundPanel
      title="Entry not found"
      message="The requested entry could not be found. It may have been deleted, moved, or is no longer available."
      requestedLabel="Requested id"
      requestedValue={page.entry}
      actionLabel={`Go to ${root.label}`}
      onAction={() =>
        setRoute({
          workspace: page.workspace,
          root: page.root,
          locale: page.locale ?? undefined
        })
      }
    />
  )
}

export interface NotFoundPanelProps {
  title: string
  message: string
  requestedLabel: string
  requestedValue: string
  actionLabel?: string
  onAction?: () => void
}

export function NotFoundPanel({
  title,
  message,
  requestedLabel,
  requestedValue,
  actionLabel,
  onAction
}: NotFoundPanelProps) {
  return (
    <PageLayout>
      <PageContent className={styles.MissingEntry()}>
        <Empty variant="card">
          <EmptyHeader>
            <EmptyMedia variant="icon" className={styles.MissingEntry.media()}>
              <Icon icon={IcBaselineErrorOutline} />
            </EmptyMedia>
            <EmptyTitle as="h1">{title}</EmptyTitle>
            <EmptyDescription>{message}</EmptyDescription>
            <EmptyDescription>
              {requestedLabel}: <Code>{requestedValue}</Code>
            </EmptyDescription>
          </EmptyHeader>
          {onAction && actionLabel && (
            <EmptyContent>
              <Button onClick={onAction}>{actionLabel}</Button>
            </EmptyContent>
          )}
        </Empty>
      </PageContent>
    </PageLayout>
  )
}

interface EntryViewToggleProps {
  entry: EntryAtoms
  page: Page
}

function EntryViewToggle({entry, page}: EntryViewToggleProps) {
  const entryView = useAtomValueRaw(entry.view)
  const view = page.view ?? entryView
  const setRoute = useSetAtom(routeAtom)
  const nextView = view === 'overview' ? 'edit' : 'overview'
  const label = nextView === 'overview' ? 'Show overview' : 'Edit entry'
  const tooltip = nextView === 'overview' ? 'Overview view' : 'Edit view'
  const ViewIcon = nextView === 'overview' ? IcOutlineViewList : IcRoundEdit
  return (
    <Tooltip delayDuration={300}>
      <TooltipTrigger
        aria-label={label}
        variant="ghost"
        icon={ViewIcon}
        size="icon"
        onClick={() =>
          setRoute({
            workspace: page.workspace,
            root: page.root,
            entry: page.entry,
            locale: page.locale ?? undefined,
            view: nextView
          })
        }
      />
      <TooltipContent>{tooltip}</TooltipContent>
    </Tooltip>
  )
}

interface EntryEditorContentProps {
  page: Page
  entry: EntryAtoms
  copyTranslationSource: boolean
  isSidebarOpen: boolean
  localeData: EntryLocaleAtoms
  parentNeedsTranslation: boolean
  richTextImages: ReadonlyMap<string, ResolvedEditorImage>
  selectedEntry: Entry
  sidebar: EntrySidebarProps | undefined
  sourceLocale: string | null
  /** The node shown, another version than the one edited is read-only */
  node: ReactiveNode<object>
  /** The node holding the edits, leaving the page saves or discards these */
  editNode: ReactiveNode<object>
}

interface EntryOverviewProps {
  entry: EntryAtoms
  explorerPage: ExplorerReadyPage
  page: Page
  root: RootAtoms
  selectedEntry: Entry
}

function EntryOverview({
  entry,
  explorerPage,
  page,
  root,
  selectedEntry
}: EntryOverviewProps) {
  const setRoute = useSetAtom(routeAtom)
  const policy = useAtomValueRaw(policyAtom)
  const parentId = selectedEntry.parentId
  return (
    <PageLayout>
      <Explorer
        controls={
          <div className={styles.EntryOverview.mobileActions()}>
            <CreateEntryButton root={root} toolbar />
          </div>
        }
        explorer={root.children(entry.id)}
        page={explorerPage}
        readOnly={
          !policy.canUpdate(selectedEntry) ||
          (explorerPage.isMedia && !explorerPage.canUpload)
        }
        headerEntry={{
          backLabel: parentId ? 'Back to parent entry' : 'Back to root',
          title: selectedEntry.title,
          onBack() {
            setRoute({
              workspace: selectedEntry.workspace,
              root: selectedEntry.root,
              entry: parentId ?? undefined,
              locale: page.locale ?? undefined
            })
          }
        }}
        titleControls={<EntryViewToggle entry={entry} page={page} />}
      />
    </PageLayout>
  )
}

function EntryEditorContent({
  page,
  entry,
  copyTranslationSource,
  isSidebarOpen,
  localeData,
  parentNeedsTranslation,
  richTextImages,
  selectedEntry,
  sidebar,
  sourceLocale,
  node,
  editNode
}: EntryEditorContentProps) {
  const typeName = useAtomValueRaw(entry.type)
  const type = useAtomValueRaw(typeAtoms(typeName))
  const hasChildren = useAtomValueRaw(entry.hasChildren)
  const defaultView = useAtomValueRaw(entry.view)
  const sourceLocales = useAtomValueRaw(entry.translationSourceLocales)
  const parentPaths = useAtomValueRaw(entry.parentPaths)
  const versions = useAtomValueRaw(localeData.versions)
  const config = useAtomValueRaw(configAtom)
  const policy = useAtomValueRaw(policyAtom)
  const View = type.customView
  const {locale} = page
  const isUntranslated = selectedEntry.locale !== locale
  const setCopyTranslationSource = useSetAtom(localeData.copyTranslationSource)
  const setSourceLocale = useSetAtom(localeData.translationSourceLocale)
  const saveDraft = useSetAtom(localeData.saveDraft)
  const publishEdits = useSetAtom(localeData.publishEdits)
  const schedules = useAtomValueRaw(localeData.schedules)
  const schedule = useSetAtom(localeData.schedule)
  const openScheduling = useSetAtom(localeData.openScheduling)
  const hasErrors = useAtomValueRaw(localeData.hasErrors(editNode))
  const reset = useSetAtom(editNode.reset)
  const [mergeNotice, setMergeNotice] = useAtom(localeData.mergeNotice)
  const [routeBlock, setRouteBlock] = useAtom(routeBlockAtom)
  const setRouteGuard = useSetAtom(routeGuardAtom)
  const setOpenEdits = useSetAtom(openEditsAtom)
  const setSidebarOpen = useSetAtom(
    entrySidebarOpen(Boolean(useAtomValueRaw(entry.preview)))
  )
  const editorBodyRef = useRef<HTMLDivElement>(null)
  const isMediaFile = isFileType(type.type)
  const isFolder = isMediaLibrary(type.type)
  const isMedia = isMediaFile || isFolder
  const activeVersion = Array.from(versions.values()).find(
    version => version.active
  )
  assert(activeVersion, `Entry "${entry.id}" has no active version`)
  const access = policy.get(activeVersion)
  const canSaveDraft = !isMedia && Boolean(config.enableDrafts) && access.update
  const dirtyActions = entryDirtyActions(access.publish, canSaveDraft)

  const discardAndConfirm = () => {
    reset()
    routeBlock?.confirm()
  }

  // Stay to merge the edits when another editor saved meanwhile
  const publishAndConfirm = async () => {
    if (await publishEdits(editNode)) routeBlock?.confirm()
    else setRouteBlock(null)
  }

  const saveDraftAndConfirm = async () => {
    if (await saveDraft(editNode)) routeBlock?.confirm()
    else setRouteBlock(null)
  }

  // Another language can change this one, eg. through shared fields
  const refreshEditing = useSetAtom(localeData.refreshEditing)
  const hasUncommitted = useAtomValueRaw(hasUncommittedAtom)
  useEffect(() => {
    void refreshEditing()
  }, [refreshEditing, selectedEntry, hasUncommitted])

  useEffect(() => {
    setRouteGuard(editNode.isDirty)
    const open = {
      entryId: entry.id,
      locale: localeData.requestedLocale,
      node: editNode
    }
    setOpenEdits(open)
    return () => {
      setRouteGuard(current => (current === editNode.isDirty ? null : current))
      setOpenEdits(current => (current === open ? null : current))
    }
  }, [entry.id, localeData, editNode, setOpenEdits, setRouteGuard])

  useLayoutEffect(() => {
    if (editorBodyRef.current) editorBodyRef.current.scrollTop = 0
  }, [entry.id])

  const translationBanner = isUntranslated && (
    <EntryTranslationBanner
      copyFromSource={copyTranslationSource}
      parentNeedsTranslation={parentNeedsTranslation}
      sourceLocale={sourceLocale}
      sourceLocales={sourceLocales}
      onCopyFromSourceChange={setCopyTranslationSource}
      onSourceLocaleChange={setSourceLocale}
    />
  )
  const banner =
    translationBanner ||
    (mergeNotice && (
      <Alert>
        <AlertDescription>{mergeNotice}</AlertDescription>
        <AlertActions>
          <Button
            size="sm"
            variant="outline"
            onClick={() => setMergeNotice(undefined)}
          >
            Dismiss
          </Button>
        </AlertActions>
      </Alert>
    ))

  let editorBody = (
    <>
      <PageContent
        ref={editorBodyRef}
        contained
        className={styles.EntryEditor.body()}
      >
        <div className={styles.EntryEditor.fields()}>
          {banner && (
            <div className={styles.EntryEditor.banner()}>{banner}</div>
          )}
          {!isUntranslated &&
            (['publish', 'unpublish'] as const).map(action => {
              const scheduled = schedules[action]
              if (!scheduled) return null
              return (
                <div key={action} className={styles.EntryEditor.banner()}>
                  <EntryScheduleNotice
                    action={action}
                    schedule={scheduled}
                    editable={access.publish}
                    onChange={openScheduling}
                    onCancel={action => schedule(action, null)}
                  />
                </div>
              )
            })}

          <NodeEditor node={node} type={entryForm(type.type)}>
            <EntryFields />
          </NodeEditor>
        </div>
      </PageContent>
    </>
  )

  if (isMediaFile) {
    editorBody = (
      <>
        <PageContent ref={editorBodyRef} className={styles.EntryEditor.body()}>
          {banner && (
            <div className={styles.EntryEditor.viewBanner()}>{banner}</div>
          )}
          <NodeEditor node={node} type={type.type}>
            <FileEditor
              parentPaths={parentPaths}
              workspace={selectedEntry.workspace}
            />
          </NodeEditor>
        </PageContent>
      </>
    )
  }

  // A type view takes the place of the form and edits the same node, so the
  // header, sidebar and route guard save and guard its changes
  if (View) {
    editorBody = (
      <>
        {banner && (
          <div className={styles.EntryEditor.viewBanner()}>{banner}</div>
        )}
        <PageContent ref={editorBodyRef} className={styles.EntryEditor.view()}>
          <NodeEditor node={node} type={entryForm(type.type)}>
            <View type={type.type} />
          </NodeEditor>
        </PageContent>
      </>
    )
  }

  const mainEditor = (
    <PageLayout className={styles.EntryEditor()}>
      <EntryHeader
        controls={
          hasChildren || defaultView === 'overview' ? (
            <EntryViewToggle entry={entry} page={page} />
          ) : undefined
        }
        entry={entry}
        isSidebarOpen={isSidebarOpen}
        localeData={localeData}
        node={node}
        onSidebarOpenChange={sidebar ? setSidebarOpen : undefined}
        parentNeedsTranslation={parentNeedsTranslation}
        selectedEntry={selectedEntry}
      />

      {editorBody}

      <div id="alinea-toolbar" className={styles.EntryEditor.toolbar()} />
    </PageLayout>
  )

  return (
    <>
      <DashboardModal
        open={Boolean(routeBlock)}
        onOpenChange={open => !open && setRouteBlock(null)}
      >
        {routeBlock && (
          <DashboardModalDialog label="Confirm navigation">
            <DashboardModalContent>
              This entry has unsaved changes
              {dirtyActions.publish && hasErrors
                ? ', and some fields are invalid'
                : ''}
            </DashboardModalContent>
            <DashboardModalFooter>
              <Button onClick={discardAndConfirm} variant="ghost">
                Discard my changes
              </Button>
              <div className={styles.EntryEditorContent.navigationActions()}>
                {dirtyActions.publish && (
                  <Button
                    onClick={publishAndConfirm}
                    color={canSaveDraft ? 'secondary' : 'primary'}
                    icon={IcRoundCheck}
                  >
                    {hasErrors ? 'Publish anyway' : 'Publish'}
                  </Button>
                )}
                {dirtyActions.saveDraft && (
                  <Button
                    onClick={saveDraftAndConfirm}
                    color="primary"
                    icon={IcRoundSave}
                  >
                    Save as draft
                  </Button>
                )}
              </div>
            </DashboardModalFooter>
          </DashboardModalDialog>
        )}
      </DashboardModal>
      <EntryScope
        entry={entry}
        localeData={localeData}
        richTextImages={richTextImages}
        selectedEntry={selectedEntry}
      >
        <BlockSheetProvider>
          <EntryEditorLayout
            sidebar={
              sidebar &&
              isSidebarOpen && (
                <EntrySidebar {...sidebar} onOpenChange={setSidebarOpen} />
              )
            }
          >
            {mainEditor}
          </EntryEditorLayout>
        </BlockSheetProvider>
      </EntryScope>
    </>
  )
}
