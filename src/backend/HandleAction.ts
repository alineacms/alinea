export enum HandleAction {
  Auth = 'auth',
  Capabilities = 'capabilities',
  User = 'user',
  Resolve = 'resolve',
  Submit = 'submit',
  Submissions = 'submissions',
  SubmissionFile = 'submissionFile',
  FormUpload = 'formUpload',
  FormStatus = 'formStatus',
  /** The answers of a visitor, sent by their browser */
  FormSend = 'formSend',
  /** A ticket to upload a file, asked by the browser of a visitor */
  FormTicket = 'formTicket',
  Pending = 'pending',
  Sync = 'sync',
  Draft = 'draft',
  History = 'history',
  PreviewToken = 'previewToken',
  Share = 'share',
  Mutate = 'mutate',
  Schedule = 'schedule',
  ScheduleStatus = 'scheduleStatus',
  Upload = 'upload',
  Tree = 'tree',
  Sha = 'sha',
  Blob = 'blob'
}
