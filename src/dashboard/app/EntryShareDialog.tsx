import {Button, Switch, Text, TextField, Timestamp} from '#/components.js'
import type {EntryShare} from '#/core/Share.js'
import styler from '@alinea/styler'
import {useAtomValueRaw} from 'jotai'
import {useEffect, useState, useTransition} from 'react'
import {clientAtom} from '../atoms/core.js'
import {shareUrlAtom} from '../atoms/share.js'
import {IcBaselineContentCopy, IcRoundCheck, IcRoundLink} from '../icons.js'
import css from './EntryShareDialog.module.css'
import {
  DashboardModal,
  DashboardModalContent,
  DashboardModalDialog,
  DashboardModalFooter
} from './ui/DashboardModal.js'

const styles = styler(css)

export interface ShareTarget {
  entryId: string
  locale: string | null
}

/** The entry a share dialog is open for, with the link it had then */
export interface EntryShareRequest {
  target: ShareTarget
  title: string
  share: EntryShare | undefined
}

export interface EntryShareDialogProps {
  /** Leave out to close the dialog */
  request?: EntryShareRequest
  onClose(): void
}

/**
 * Turns the link on or off that shows the latest draft of an entry to people
 * without an account, and copies it
 */
export function EntryShareDialog({request, onClose}: EntryShareDialogProps) {
  // The dialog keeps showing the last entry while it closes
  const [shown, setShown] = useState(request)
  const [share, setShare] = useState(request?.share)
  if (request && request !== shown) {
    setShown(request)
    setShare(request.share)
  }
  const current = request ?? shown
  return (
    <DashboardModal
      open={Boolean(request)}
      onOpenChange={isOpen => {
        if (!isOpen) onClose()
      }}
    >
      {current && (
        <EntryShareDialogContent
          request={current}
          share={share}
          onShareChange={setShare}
          onClose={onClose}
        />
      )}
    </DashboardModal>
  )
}

interface EntryShareDialogContentProps {
  request: EntryShareRequest
  share: EntryShare | undefined
  onShareChange(share: EntryShare | undefined): void
  onClose(): void
}

function EntryShareDialogContent({
  request,
  share,
  onShareChange,
  onClose
}: EntryShareDialogContentProps) {
  const client = useAtomValueRaw(clientAtom)
  const formatUrl = useAtomValueRaw(shareUrlAtom)
  const [isPending, startTransition] = useTransition()
  const [copied, setCopied] = useState(false)

  // The copied state reads as feedback for a moment, then resets
  useEffect(() => {
    if (!copied) return
    const timeout = setTimeout(() => setCopied(false), 2000)
    return () => clearTimeout(timeout)
  }, [copied])

  function setShared(shared: boolean) {
    const {entryId, locale} = request.target
    startTransition(async () => {
      if (shared) onShareChange(await client.createShare(entryId, locale))
      else {
        await client.removeShare(entryId, locale)
        onShareChange(undefined)
      }
    })
  }

  async function copy(url: string) {
    await navigator.clipboard.writeText(url)
    setCopied(true)
  }

  return (
    <DashboardModalDialog label="Share draft">
      <DashboardModalContent>
        <div className={styles.EntryShareDialog()}>
          <div className={styles.EntryShareDialog.option()}>
            <span className={styles.EntryShareDialog.option.icon()}>
              <IcRoundLink />
            </span>
            <div className={styles.EntryShareDialog.option.text()}>
              <Text as="p" weight="medium">
                Share with a link
              </Text>
              <Text as="p" size="sm" color="muted">
                Anyone with the link can view the latest draft of{' '}
                <strong>{request.title}</strong> without signing in. It shows
                each new draft once it is saved.
              </Text>
            </div>
            <Switch
              aria-label="Share with a link"
              checked={Boolean(share)}
              disabled={isPending}
              onCheckedChange={setShared}
            />
          </div>
          {share && (
            <div className={styles.EntryShareDialog.link()}>
              <div className={styles.EntryShareDialog.link.row()}>
                <TextField
                  aria-label="Share link"
                  className={styles.EntryShareDialog.link.url()}
                  value={formatUrl(share)}
                  readOnly
                  onFocus={event => {
                    if (event.target instanceof HTMLInputElement)
                      event.target.select()
                  }}
                />
                <Button
                  variant="outline"
                  icon={copied ? IcRoundCheck : IcBaselineContentCopy}
                  onClick={() => copy(formatUrl(share))}
                >
                  {copied ? 'Copied' : 'Copy link'}
                </Button>
              </div>
              <Text as="p" size="xs" color="muted">
                Created
                {share.createdBy ? ` by ${share.createdBy}` : ''} on{' '}
                <Timestamp date={share.createdAt} format="date" />. Turn sharing
                off to stop the link from working.
              </Text>
            </div>
          )}
        </div>
      </DashboardModalContent>
      <DashboardModalFooter>
        <div className={styles.EntryShareDialog.actions()}>
          <Button onClick={onClose}>Done</Button>
        </div>
      </DashboardModalFooter>
    </DashboardModalDialog>
  )
}
