import {Config} from 'alinea'
import {createCMS} from 'alinea/next'
import {IcRoundTranslate, IcRoundUploadFile} from 'alinea/dashboard/icons'
import * as schema from './schema'

const editor = Config.role('Editor', {
  permissions(policy) {
    policy.set(
      {
        allow: {all: true}
      },
      {
        workspace: cms.workspaces.secondary,
        deny: {read: true}
      },
      {
        root: cms.workspaces.primary.pages,
        deny: {read: true}
      },
      {
        root: cms.workspaces.primary.fields,
        grant: 'explicit',
        allow: {read: true}
      },
      {
        id: '2dgfSWKFaEqxaimsO32A1sR9iMw',
        allow: {read: true, update: true}
      },
      {
        id: '2rhtUtAwO0RU47pXOJwZBXQsN82',
        allow: {read: true},
        deny: {update: true}
      },
      {
        field: schema.FieldPermissions.readOnlyByRole,
        deny: {update: true}
      },
      {
        field: schema.FieldPermissions.hiddenByRole,
        deny: {read: true}
      }
    )
  }
})

export const cms = createCMS({
  enableDrafts: true,
  enableScheduling: true,
  preview: true,
  handlerUrl: '/api/cms',
  baseUrl: {
    // Preview deployments talk to their own handler; production uses the
    // custom domain so server-side calls skip Vercel's deployment protection.
    production:
      process.env.VERCEL_ENV === 'production'
        ? 'dev.alineacms.com'
        : (process.env.VERCEL_URL ?? 'dev.alineacms.com'),
    // Set when port 3000 is taken, eg. by another checkout
    development: process.env.NEXT_PUBLIC_DEV_URL ?? 'http://localhost:3000'
  },
  schema,
  roles: {editor},
  maxUploadSize: 10_000_000,
  workspaces: {
    primary: Config.workspace('Primary workspace', {
      mediaDir: 'public',
      source: 'content/primary',
      roots: {
        fields: Config.root('Fields', {
          icon: IcRoundUploadFile
        }),
        pages: Config.root('Languages', {
          contains: [
            schema.Page,
            schema.Folder,
            schema.LinkFields,
            schema.SharedFields
          ],
          icon: IcRoundTranslate,
          i18n: {
            locales: ['en', 'fr', 'nl-BE', 'nl-NL']
          },
          children: {
            seededPath: Config.page({
              type: schema.Page,
              fields: {
                title: 'Seeded page'
              }
            })
          }
        }),
        forms: Config.root('Forms', {
          contains: [schema.FormEntry]
        }),
        custom: Config.root('Custom', {
          contains: [schema.CustomPage],
          view: './src/CustomRootView.tsx#CustomRootView'
        }),
        media: Config.media()
      }
    }),
    secondary: Config.workspace('Secondary workspace', {
      source: 'content/secondary',
      roots: {
        pages: Config.root('Pages', {
          contains: ['Page', 'Folder']
        })
      }
    })
  }
})
