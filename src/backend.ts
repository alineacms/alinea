export {
  createBackend,
  type BackendFactory,
  type BackendOptions,
  type BackendPart,
  type DatabaseDeclaration
} from './backend/api/CreateBackend.js'
export * as auth from './backend/api/auth.js'
export {database} from './backend/api/database.js'
export {github} from './backend/api/github.js'
export * as uploads from './backend/api/uploads.js'
export * as formFiles from './backend/api/formFiles.js'
export type {
  FormFileStorage,
  FormMail,
  FormMailAttachment,
  FormMailer,
  FormRateLimit,
  FormSendEvent,
  FormSubmitEvent,
  FormsOptions,
  FormUploadUrl
} from './core/Forms.js'
