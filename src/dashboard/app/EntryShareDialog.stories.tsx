import {cms, db} from '#/dashboard/fixture/cms.ts?alinea'
import {StoryProvider} from '#/dashboard/StoryProvider.js'
import type {EntryShare} from '#/core/Share.js'
import {useState} from 'react'
import {EntryShareDialog} from './EntryShareDialog.js'

const target = {entryId: 'about', locale: null}
// The link is served by the handler of the site
const config = {
  ...cms.config,
  baseUrl: 'https://www.example.com',
  handlerUrl: '/api/cms'
}

interface EntryShareDialogStoryProps {
  share?: EntryShare
}

function EntryShareDialogStory(props: EntryShareDialogStoryProps) {
  const [open, setOpen] = useState(true)
  const [share, setShare] = useState(props.share)
  return (
    <StoryProvider client={db} config={config}>
      <button type="button" onClick={() => setOpen(true)}>
        Share draft
      </button>
      <EntryShareDialog
        open={open}
        target={target}
        share={share}
        onShareChange={setShare}
        onClose={() => setOpen(false)}
      />
    </StoryProvider>
  )
}

/** The entry is not shared yet, the switch makes its link */
export function NotShared() {
  return <EntryShareDialogStory />
}

/** A link made earlier, which the switch turns off */
export function Shared() {
  return (
    <EntryShareDialogStory
      share={{
        id: 'k3VxW9pQ2mZr7TfLb4Yc8NhD',
        entryId: target.entryId,
        locale: target.locale,
        createdAt: Date.now() - 3 * 24 * 60 * 60 * 1000,
        createdBy: 'Stijn Codeurs'
      }}
    />
  )
}

export default {
  title: 'Dashboard / EntryShareDialog'
}
