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

export interface EntryShareDialogProps {
  open: boolean
  target: ShareTarget
  /** The link of the entry, if it is shared */
  share: EntryShare | undefined
  onShareChange(share: EntryShare | undefined): void
  onClose(): void
}

/**
 * Turns the link on or off that shows the latest draft of an entry to people
 * without an account, and copies it
 */
export function EntryShareDialog({
  open,
  target,
  share,
  onShareChange,
  onClose
}: EntryShareDialogProps) {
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
    const {entryId, locale} = target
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
    <DashboardModal
      open={open}
      onOpenChange={isOpen => {
        if (!isOpen) onClose()
      }}
    >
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
                  Anyone with the link can view the latest draft without signing
                  in. It shows each new draft once it is saved.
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
                  <Timestamp date={share.createdAt} format="date" />. Turn
                  sharing off to stop the link from working.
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
    </DashboardModal>
  )
}
