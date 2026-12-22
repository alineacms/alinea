import {BasicAuth} from '#/backend/api/BasicAuth.js'
import {composeBackend} from '#/backend/api/CreateBackend.js'
import {MissingCredentialsError} from '#/backend/Auth.js'
import {type AfterCommitContext, createHandler} from '#/backend/Handler.js'
import {syncWait} from '#/backend/util/Syncable.js'
import {OutdatedDashboardError} from '#/core/OutdatedDashboardError.js'
import {AuthResultType} from '#/cloud/AuthResult.js'
import {decodeBlobSequence} from '#/core/BlobTransport.js'
import {createCMS} from '#/core.js'
import {
  type AuthOptions,
  type AuthedContext,
  configFingerprintHeader,
  type RequestContext,
  type Revision
} from '#/core/Connection.js'
import {LocalDB} from '#/database/LocalDB.js'
import {MemoryShares} from '#/cli/serve/MemoryShares.js'
import type {EntryShare} from '#/core/Share.js'
import {Entry} from '#/core/Entry.js'
import type {ScheduleRun} from '#/core/EntrySchedule.js'
import {MediaFile, MediaLibrary} from '#/core/media/MediaTypes.js'
import {role} from '#/core/Role.js'
import type {User} from '#/core/User.js'
import {Config, Field} from '#/index.js'
import {suite} from '@alinea/suite'
import {jest} from 'bun:test'

const test = suite(import.meta)

const Page = Config.document('Page', {
  fields: {}
})

const main = Config.workspace('Main', {
  source: 'content',
  roots: {
    pages: Config.root('Pages')
  }
})

test('requires member management capability for user management', async () => {
  const cms = createCMS({
    schema: {Page},
    workspaces: {main},
    roles: {
      editor: role('Editor', {
        permissions() {}
      }),
      owner: role('Owner', {
        permissions(policy) {
          policy.set({
            allow: {
              manageMembers: true
            }
          })
        }
      })
    }
  })
  const db = new LocalDB(cms.config)
  let userRoles = ['editor']
  let listCalls = 0
  const handle = createHandler({
    cms,
    db,
    remote(context) {
      return composeBackend({
        async verify(): Promise<AuthedContext> {
          return {
            ...context,
            token: 'test',
            user: {
              email: 'ada@example.com',
              roles: userRoles,
              sub: 'ada@example.com'
            }
          }
        },
        async enrichUser(user: User): Promise<User> {
          return user
        },
        async listUsers(): Promise<Array<User>> {
          listCalls += 1
          return []
        }
      })
    }
  })

  const denied = await handle(userRequest('list'), requestContext())
  test.is(denied.status, 401)
  test.is(listCalls, 0)

  userRoles = ['owner']
  const allowed = await handle(userRequest('list'), requestContext())
  test.is(allowed.status, 200)
  test.is(listCalls, 1)
})

test('reports missing user api capability without listUsers', async () => {
  const cms = createCMS({
    schema: {Page},
    workspaces: {main}
  })
  const db = new LocalDB(cms.config)
  const handle = createHandler({
    cms,
    db,
    remote() {
      return composeBackend({})
    }
  })

  const response = await handle(capabilitiesRequest(), requestContext())
  test.is(response.status, 200)
  test.equal(await response.json(), {
    users: false,
    shares: false
  })
})

test('reports user api capability when listUsers exists', async () => {
  const cms = createCMS({
    schema: {Page},
    workspaces: {main}
  })
  const db = new LocalDB(cms.config)
  const handle = createHandler({
    cms,
    db,
    remote() {
      return composeBackend({
        async listUsers(): Promise<Array<User>> {
          return []
        }
      })
    }
  })

  const response = await handle(capabilitiesRequest(), requestContext())
  test.is(response.status, 200)
  test.equal(await response.json(), {
    users: true,
    shares: false
  })
})

test('uses the global sync interval unless overridden or disabled', async () => {
  const cms = createCMS({
    schema: {Page},
    workspaces: {main},
    syncInterval: 0
  })
  const db = new LocalDB(cms.config)
  const syncWith = db.syncWith.bind(db)
  let syncCalls = 0
  db.syncWith = remote => {
    syncCalls += 1
    return syncWith(remote)
  }
  const handle = createHandler({
    cms,
    db,
    remote(context) {
      return composeBackend(db, {
        async verify(): Promise<AuthedContext> {
          return {
            ...context,
            token: 'test',
            user: {roles: ['admin'], sub: 'admin'}
          }
        }
      })
    }
  })

  const globallyConfigured = await handle(resolveRequest({}), requestContext())
  test.is(globallyConfigured.status, 200)
  test.is(syncCalls, 1)

  const overridden = await handle(
    resolveRequest({syncInterval: 3600}),
    requestContext()
  )
  test.is(overridden.status, 200)
  test.is(syncCalls, 1)

  const disabled = await handle(
    resolveRequest({disableSync: true, syncInterval: 0}),
    requestContext()
  )
  test.is(disabled.status, 200)
  test.is(syncCalls, 1)
})

test('allows production route syncs authenticated with the release key', async () => {
  const cms = createCMS({schema: {Page}, workspaces: {main}})
  const db = new LocalDB(cms.config)
  const handle = createHandler({
    cms,
    db,
    remote() {
      return composeBackend(db, {
        async verify(): Promise<AuthedContext> {
          throw new MissingCredentialsError('Missing user credentials')
        }
      })
    }
  })
  const context = {...requestContext(), isDev: false}
  const request = resolveRequest({})
  request.headers.set('authorization', 'Bearer test')

  const response = await handle(request, context)

  test.is(response.status, 200)
})

test('includes capabilities with the enriched auth status user', async () => {
  const cms = createCMS({
    schema: {Page},
    workspaces: {main}
  })
  const db = new LocalDB(cms.config)
  const handle = createHandler({
    cms,
    db,
    remote() {
      return composeBackend({
        async authenticate(
          _request: Request,
          options: AuthOptions
        ): Promise<Response> {
          const user = {
            email: 'ada@example.com',
            roles: [],
            sub: 'ada@example.com'
          }
          return Response.json({
            type: AuthResultType.Authenticated,
            ...(await options.authenticated(user))
          })
        },
        async enrichUser(user: User): Promise<User> {
          return {...user, roles: ['admin']}
        }
      })
    }
  })

  const response = await handle(authStatusRequest(), requestContext())

  test.is(response.status, 200)
  test.equal(await response.json(), {
    type: AuthResultType.Authenticated,
    capabilities: {users: false, shares: false},
    user: {
      email: 'ada@example.com',
      roles: ['admin'],
      sub: 'ada@example.com'
    }
  })
})

test('reports capability failures as server errors during auth', async () => {
  const cms = createCMS({schema: {Page}, workspaces: {main}})
  const db = new LocalDB(cms.config)
  const handle = createHandler({
    cms,
    db,
    remote(context) {
      return composeBackend(
        new BasicAuth(context, () => ({
          email: 'ada@example.com',
          roles: ['admin'],
          sub: 'ada@example.com'
        })),
        {
          async capabilities() {
            throw new Error('Capabilities unavailable')
          }
        }
      )
    }
  })
  const request = authStatusRequest()
  request.headers.set('authorization', 'Basic YWRhOnRlc3Q=')

  const response = await handle(request, requestContext())

  test.is(response.status, 500)
  test.equal(await response.json(), {
    success: false,
    error: 'Failed to complete authentication'
  })
})

test('adds enriched user to commit requests', async () => {
  const cms = createCMS({
    schema: {Page},
    workspaces: {main}
  })
  const db = new LocalDB(cms.config)
  let commitUser: User | undefined
  const handle = createHandler({
    cms,
    db,
    remote(context) {
      return composeBackend({
        async verify(): Promise<AuthedContext> {
          return {
            ...context,
            token: 'test',
            user: {
              email: 'ada@example.com',
              roles: ['admin'],
              sub: 'ada@example.com'
            }
          }
        },
        async enrichUser(user: User): Promise<User> {
          return {...user, name: 'Ada Lovelace'}
        },
        async getTreeIfDifferent() {
          return undefined
        },
        async *getBlobs() {},
        async write(request) {
          commitUser = request.user
          return {sha: request.intoSha}
        }
      })
    }
  })

  const response = await handle(
    new Request('http://localhost/api?action=mutate', {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json'
      },
      body: JSON.stringify([])
    }),
    requestContext()
  )

  test.is(response.status, 200)
  test.equal(commitUser, {
    email: 'ada@example.com',
    name: 'Ada Lovelace',
    roles: ['admin'],
    sub: 'ada@example.com'
  })
})

test('forwards authenticated mutations before handling them locally', async () => {
  const cms = createCMS({schema: {Page}, workspaces: {main}})
  const db = new LocalDB(cms.config)
  let beforeCommitCalls = 0
  let forwardedUser: User | undefined
  let forwardedMutations: unknown
  const handle = createHandler({
    cms,
    db,
    remote(context) {
      return composeBackend({
        async verify(): Promise<AuthedContext> {
          return {
            ...context,
            token: 'test-token',
            user: {roles: ['admin'], sub: 'admin'}
          }
        },
        async enrichUser(user: User): Promise<User> {
          return {...user, name: 'Admin'}
        }
      })
    },
    async forwardMutations(request, context) {
      forwardedUser = context.user
      forwardedMutations = await request.json()
      return Response.json({sha: 'forwarded'})
    },
    beforeCommit() {
      beforeCommitCalls += 1
    }
  })
  const mutations = [
    {
      op: 'create',
      id: 'forwarded-entry',
      type: 'Page',
      locale: null,
      data: {title: 'Forwarded'}
    }
  ]

  const response = await handle(mutationRequest(mutations), requestContext())

  test.is(response.status, 200)
  test.equal(await response.json(), {sha: 'forwarded'})
  test.equal(forwardedMutations, mutations)
  test.equal(forwardedUser, {
    name: 'Admin',
    roles: ['admin'],
    sub: 'admin'
  })
  test.is(beforeCommitCalls, 0)
  test.not.ok(await db.first({id: 'forwarded-entry', status: 'all'}))
})

test('handles a mutation locally when forwarding declines after reading it', async () => {
  const cms = createCMS({schema: {Page}, workspaces: {main}})
  const db = new LocalDB(cms.config)
  let forwardedMutations: unknown
  const handle = createHandler({
    cms,
    db,
    remote(context) {
      return composeBackend(db, {
        async verify(): Promise<AuthedContext> {
          return {
            ...context,
            token: 'test',
            user: {roles: ['admin'], sub: 'admin'}
          }
        }
      })
    },
    async forwardMutations(request) {
      forwardedMutations = await request.json()
      return undefined
    }
  })
  const mutations = [
    {
      op: 'create',
      id: 'local-entry',
      type: 'Page',
      locale: null,
      data: {title: 'Local'}
    }
  ]

  const response = await handle(mutationRequest(mutations), requestContext())

  test.is(response.status, 200)
  test.equal(forwardedMutations, mutations)
  test.ok(await db.first({id: 'local-entry', status: 'all'}))
})

test('runs commit hooks around a successful commit', async () => {
  const cms = createCMS({
    schema: {Page},
    workspaces: {main}
  })
  const db = new LocalDB(cms.config)
  const calls: Array<string> = []
  const committedShas: Array<string> = []
  const users = new Set<string>()
  const handle = createHandler({
    cms,
    db,
    remote(context) {
      return composeBackend(db, {
        async verify(): Promise<AuthedContext> {
          return {
            ...context,
            token: 'test',
            user: {roles: ['admin'], sub: 'admin'}
          }
        }
      })
    },
    beforeCommit({mutations, user}) {
      calls.push(`beforeCommit:${mutations.map(({op}) => op).join(',')}`)
      users.add(user.sub)
    },
    afterCommit({mutations, sha, user}) {
      calls.push(`afterCommit:${mutations.map(({op}) => op).join(',')}`)
      committedShas.push(sha)
      users.add(user.sub)
    }
  })

  const createResponse = await handle(
    mutationRequest([
      {
        op: 'create',
        id: 'hook-entry',
        type: 'Page',
        locale: null,
        data: {title: 'Original'}
      }
    ]),
    requestContext()
  )
  test.is(createResponse.status, 200)
  const createResult = (await createResponse.json()) as {sha: string}

  const updateResponse = await handle(
    mutationRequest([
      {
        op: 'update',
        id: 'hook-entry',
        locale: null,
        status: 'published',
        set: {title: 'Requested update'}
      }
    ]),
    requestContext()
  )
  test.is(updateResponse.status, 200)
  const updateResult = (await updateResponse.json()) as {sha: string}

  const archiveResponse = await handle(
    mutationRequest([{op: 'archive', id: 'hook-entry', locale: null}]),
    requestContext()
  )
  test.is(archiveResponse.status, 200)
  const archiveResult = (await archiveResponse.json()) as {sha: string}

  const removeResponse = await handle(
    mutationRequest([{op: 'remove', id: 'hook-entry'}]),
    requestContext()
  )
  test.is(removeResponse.status, 200)
  const removeResult = (await removeResponse.json()) as {sha: string}

  test.equal(calls, [
    'beforeCommit:create',
    'afterCommit:create',
    'beforeCommit:update',
    'afterCommit:update',
    'beforeCommit:archive',
    'afterCommit:archive',
    'beforeCommit:remove',
    'afterCommit:remove'
  ])
  test.equal(committedShas, [
    createResult.sha,
    updateResult.sha,
    archiveResult.sha,
    removeResult.sha
  ])
  test.equal([...users], ['admin'])
})

test('afterCommit receives the committed and removed entries', async () => {
  const cms = createCMS({schema: {Page}, workspaces: {main}})
  const db = new LocalDB(cms.config)
  const contexts: Array<AfterCommitContext> = []
  const handle = createHandler({
    cms,
    db,
    remote(context) {
      return composeBackend(db, {
        async verify(): Promise<AuthedContext> {
          return {
            ...context,
            token: 'test',
            user: {roles: ['admin'], sub: 'admin'}
          }
        }
      })
    },
    afterCommit(context) {
      contexts.push(context)
    }
  })
  await handle(
    mutationRequest([
      {
        op: 'create',
        id: 'about',
        type: 'Page',
        locale: null,
        data: {title: 'About', path: 'about'}
      }
    ]),
    requestContext()
  )
  await handle(mutationRequest([{op: 'remove', id: 'about'}]), requestContext())
  const [created, removed] = contexts
  test.equal(
    created.entries.map(({id, type, title, url, status, data}) => ({
      id,
      type,
      title,
      url,
      status,
      path: data.path
    })),
    [
      {
        id: 'about',
        type: 'Page',
        title: 'About',
        url: '/about',
        status: 'published',
        path: 'about'
      }
    ]
  )
  test.equal(created.removed, [])
  test.equal(removed.entries, [])
  test.equal(removed.removed, [
    {id: 'about', type: 'Page', locale: null, url: '/about'}
  ])
})

test('runs commit hooks for publish, unpublish and move mutations', async () => {
  const cms = createCMS({schema: {Page}, workspaces: {main}})
  const db = new LocalDB(cms.config)
  const calls: Array<string> = []
  const handle = createHandler({
    cms,
    db,
    remote(context) {
      return composeBackend(db, {
        async verify(): Promise<AuthedContext> {
          return {
            ...context,
            token: 'test',
            user: {roles: ['admin'], sub: 'admin'}
          }
        }
      })
    },
    beforeCommit({mutations}) {
      calls.push(`before:${mutations.map(({op}) => op).join(',')}`)
    },
    afterCommit({mutations}) {
      calls.push(`after:${mutations.map(({op}) => op).join(',')}`)
    }
  })

  const setup = await handle(
    mutationRequest([
      {
        op: 'create',
        id: 'move-entry',
        type: 'Page',
        locale: null,
        data: {title: 'Move entry'}
      },
      {
        op: 'create',
        id: 'move-target',
        type: 'Page',
        locale: null,
        data: {title: 'Move target'}
      },
      {
        op: 'create',
        id: 'draft-entry',
        type: 'Page',
        locale: null,
        status: 'draft',
        data: {title: 'Draft entry'}
      }
    ]),
    requestContext()
  )
  test.is(setup.status, 200)
  calls.length = 0

  const publish = await handle(
    mutationRequest([
      {op: 'publish', id: 'draft-entry', locale: null, status: 'draft'}
    ]),
    requestContext()
  )
  const unpublish = await handle(
    mutationRequest([{op: 'unpublish', id: 'draft-entry', locale: null}]),
    requestContext()
  )
  const move = await handle(
    mutationRequest([
      {
        op: 'move',
        id: 'move-entry',
        target: 'move-target',
        dropPosition: 'after'
      }
    ]),
    requestContext()
  )

  test.is(publish.status, 200)
  test.is(unpublish.status, 200)
  test.is(move.status, 200)
  test.equal(calls, [
    'before:publish',
    'after:publish',
    'before:unpublish',
    'after:unpublish',
    'before:move',
    'after:move'
  ])
})

test('commits mutations returned by beforeCommit', async () => {
  const cms = createCMS({schema: {Page}, workspaces: {main}})
  const db = new LocalDB(cms.config)
  let committedTitle: unknown
  const handle = createHandler({
    cms,
    db,
    remote(context) {
      return composeBackend(db, {
        async verify(): Promise<AuthedContext> {
          return {
            ...context,
            token: 'test',
            user: {roles: ['admin'], sub: 'admin'}
          }
        }
      })
    },
    beforeCommit({mutations}) {
      return mutations.map(mutation =>
        mutation.op === 'create'
          ? {
              ...mutation,
              data: {...mutation.data, title: 'Adjusted by hook'}
            }
          : mutation
      )
    },
    afterCommit({mutations}) {
      const mutation = mutations[0]
      if (mutation.op === 'create') committedTitle = mutation.data.title
    }
  })

  const response = await handle(
    mutationRequest([
      {
        op: 'create',
        id: 'adjusted-entry',
        type: 'Page',
        locale: null,
        data: {title: 'Original'}
      }
    ]),
    requestContext()
  )
  const entry = await db.first({
    id: 'adjusted-entry',
    status: 'all',
    select: {data: Entry.data}
  })

  test.is(response.status, 200)
  test.is(entry?.data.title, 'Adjusted by hook')
  test.is(committedTitle, 'Adjusted by hook')
})

test('rejects create mutations without an id', async () => {
  const cms = createCMS({schema: {Page}, workspaces: {main}})
  const db = new LocalDB(cms.config)
  let beforeCommitCalls = 0
  let writes = 0
  const handle = createHandler({
    cms,
    db,
    remote(context) {
      return composeBackend(db, {
        async verify(): Promise<AuthedContext> {
          return {
            ...context,
            token: 'test',
            user: {roles: ['admin'], sub: 'admin'}
          }
        },
        async write(request) {
          writes += 1
          return db.write(request)
        }
      })
    },
    beforeCommit({mutations}) {
      beforeCommitCalls += 1
      return mutations.map(mutation => {
        if (mutation.op !== 'create') return mutation
        const {id: _id, ...withoutId} = mutation
        return withoutId
      })
    }
  })
  const error = console.error
  console.error = () => {}
  try {
    const missingFromRequest = await handle(
      mutationRequest([
        {
          op: 'create',
          type: 'Page',
          locale: null,
          data: {title: 'Missing from request'}
        }
      ]),
      requestContext()
    )
    const removedByHook = await handle(
      mutationRequest([
        {
          op: 'create',
          id: 'removed-by-hook',
          type: 'Page',
          locale: null,
          data: {title: 'Removed by hook'}
        }
      ]),
      requestContext()
    )

    test.is(missingFromRequest.status, 500)
    test.is(removedByHook.status, 500)
    test.is(beforeCommitCalls, 2)
    test.is(writes, 0)
  } finally {
    console.error = error
  }
})

test('publishes entries with invalid fields through the api', async () => {
  const Article = Config.document('Article', {
    fields: {
      summary: Field.text('Summary', {required: true}),
      code: Field.text('Code', {
        validate: value => (value?.startsWith('A') ? true : 'Starts with A')
      })
    }
  })
  const cms = createCMS({
    schema: {Article},
    workspaces: {main},
    enableDrafts: true
  })
  const db = new LocalDB(cms.config)
  let writes = 0
  const handle = createHandler({
    cms,
    db,
    remote(context) {
      return composeBackend(db, {
        async verify(): Promise<AuthedContext> {
          return {
            ...context,
            token: 'test',
            user: {roles: ['admin'], sub: 'admin'}
          }
        },
        async write(request) {
          writes += 1
          return db.write(request)
        }
      })
    }
  })
  const create = (status: string, data: object) =>
    handle(
      mutationRequest([
        {
          op: 'create',
          id: 'article',
          type: 'Article',
          locale: null,
          status,
          overwrite: true,
          data: {title: 'Article', ...data}
        }
      ]),
      requestContext()
    )

  // Validation warns editors in the dashboard, it doesn't block writes
  const published = await create('published', {code: 'B'})
  test.is(published.status, 200)
  test.is(writes, 1)

  const draft = await create('draft', {code: 'B'})
  test.is(draft.status, 200)
  const publish = await handle(
    mutationRequest([
      {op: 'publish', id: 'article', locale: null, status: 'draft'}
    ]),
    requestContext()
  )
  test.is(publish.status, 200)
  test.is(writes, 3)
})

test('does not report a committed mutation as failed when afterCommit throws', async () => {
  const cms = createCMS({schema: {Page}, workspaces: {main}})
  const db = new LocalDB(cms.config)
  const handle = createHandler({
    cms,
    db,
    remote(context) {
      return composeBackend(db, {
        async verify(): Promise<AuthedContext> {
          return {
            ...context,
            token: 'test',
            user: {roles: ['admin'], sub: 'admin'}
          }
        }
      })
    },
    afterCommit() {
      throw new Error('After hook failed')
    }
  })
  const error = console.error
  console.error = () => {}
  try {
    const response = await handle(
      mutationRequest([
        {
          op: 'create',
          id: 'committed-entry',
          type: 'Page',
          locale: null,
          data: {title: 'Committed'}
        }
      ]),
      requestContext()
    )

    test.is(response.status, 200)
    test.ok(await db.first({id: 'committed-entry', status: 'all'}))
  } finally {
    console.error = error
  }
})

test('does not commit when beforeCommit throws', async () => {
  const cms = createCMS({schema: {Page}, workspaces: {main}})
  const db = new LocalDB(cms.config)
  let writes = 0
  const handle = createHandler({
    cms,
    db,
    remote(context) {
      return composeBackend(db, {
        async verify(): Promise<AuthedContext> {
          return {
            ...context,
            token: 'test',
            user: {roles: ['admin'], sub: 'admin'}
          }
        },
        async write(request) {
          writes += 1
          return db.write(request)
        }
      })
    },
    beforeCommit() {
      throw new Error('Before hook failed')
    }
  })
  const error = console.error
  console.error = () => {}
  try {
    const response = await handle(
      mutationRequest([
        {
          op: 'create',
          id: 'rejected-entry',
          type: 'Page',
          locale: null,
          data: {title: 'Rejected'}
        }
      ]),
      requestContext()
    )

    test.is(response.status, 500)
    test.is(writes, 0)
    test.not.ok(await db.first({id: 'rejected-entry', status: 'all'}))
  } finally {
    console.error = error
  }
})

test('retries a forwarded commit conflict by response status', async () => {
  const cms = createCMS({schema: {Page}, workspaces: {main}})
  const db = new LocalDB(cms.config)
  let writes = 0
  let beforeCommits = 0
  let afterCommits = 0
  const handle = createHandler({
    cms,
    db,
    remote(context) {
      return composeBackend(db, {
        async verify(): Promise<AuthedContext> {
          return {
            ...context,
            token: 'test',
            user: {roles: ['admin'], sub: 'admin'}
          }
        },
        async write(request) {
          writes += 1
          if (writes === 1)
            throw Response.json({error: 'Conflict'}, {status: 409})
          return db.write(request)
        }
      })
    },
    beforeCommit() {
      beforeCommits += 1
    },
    afterCommit() {
      afterCommits += 1
    }
  })

  const response = await handle(
    mutationRequest([
      {
        op: 'create',
        id: 'retry-entry',
        type: 'Page',
        locale: null,
        data: {title: 'Retry'}
      }
    ]),
    requestContext()
  )

  test.is(response.status, 200)
  test.is(writes, 2)
  test.is(beforeCommits, 1)
  test.is(afterCommits, 1)
})

test('does not commit again when a sync moved past a landed commit', async () => {
  const cms = createCMS({schema: {Page}, workspaces: {main}})
  const remoteDb = new LocalDB(cms.config)
  const db = new LocalDB(cms.config)
  let writes = 0
  const handle = createHandler({
    cms,
    db,
    remote(context) {
      return composeBackend(remoteDb, {
        async verify(): Promise<AuthedContext> {
          return {
            ...context,
            token: 'test',
            user: {roles: ['admin'], sub: 'admin'}
          }
        },
        async write(request) {
          writes += 1
          const result = await remoteDb.write(request)
          // Another commit lands and a read syncs both in before this
          // commit is applied locally
          await remoteDb.create({type: Page, set: {title: 'Other'}})
          await db.syncWith(remoteDb)
          return result
        }
      })
    }
  })

  const response = await handle(
    mutationRequest([
      {
        op: 'create',
        id: 'landed-entry',
        type: 'Page',
        locale: null,
        data: {title: 'Landed'}
      }
    ]),
    requestContext()
  )

  test.is(response.status, 200)
  test.is(writes, 1)
  test.is(await db.sha, await remoteDb.sha)
  const titles = await db.find({type: Page, select: Entry.title})
  test.equal(titles.toSorted(), ['Landed', 'Other'])
})

test('grants permissions from the content the commit is made on', async () => {
  const cms = createCMS({
    schema: {Page},
    workspaces: {main},
    roles: {
      editor: role('Editor', {
        async permissions(policy, graph) {
          policy.set({allow: {create: true, read: true, update: true}})
          // Publishing is allowed per entry, read from the content
          const ids = await graph.find({
            type: Page,
            select: Entry.id,
            status: 'all'
          })
          for (const id of ids) policy.set({id, allow: {publish: true}})
        }
      })
    }
  })
  const remoteDb = new LocalDB(cms.config)
  const db = new LocalDB(cms.config)
  // A draft another server made, this one has not synced it yet
  await remoteDb.create({
    type: Page,
    id: 'new-draft',
    status: 'draft',
    set: {title: 'New draft'}
  })
  const handle = createHandler({
    cms,
    db,
    remote(context) {
      return composeBackend(remoteDb, {
        async verify(): Promise<AuthedContext> {
          return {
            ...context,
            token: 'test',
            user: {roles: ['editor'], sub: 'editor'}
          }
        }
      })
    }
  })

  const response = await handle(
    mutationRequest([
      {op: 'publish', id: 'new-draft', locale: null, status: 'draft'}
    ]),
    requestContext()
  )

  test.is(response.status, 200)
  const published = await remoteDb.first({
    id: 'new-draft',
    status: 'published',
    select: Entry.title
  })
  test.is(published, 'New draft')
})

test('refuses a body that only names json in a parameter of its type', async () => {
  const cms = createCMS({schema: {Page}, workspaces: {main}})
  const db = new LocalDB(cms.config)
  let writes = 0
  const handle = createHandler({
    cms,
    db,
    remote(context) {
      return composeBackend(db, {
        async verify(): Promise<AuthedContext> {
          return {
            ...context,
            token: 'test',
            user: {roles: ['admin'], sub: 'admin'}
          }
        },
        async write(request) {
          writes += 1
          return db.write(request)
        }
      })
    }
  })
  const mutation = [
    {
      op: 'create',
      id: 'entry',
      type: 'Page',
      locale: null,
      data: {title: 'Entry'}
    }
  ]
  // Sent across sites without a preflight, with the cookie of the editor
  const response = await handle(
    new Request('http://localhost/api?action=mutate', {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'text/plain; x=application/json'
      },
      body: JSON.stringify(mutation)
    }),
    requestContext()
  )
  test.is(response.status, 400)
  test.is(writes, 0)
  const accepted = await handle(mutationRequest(mutation), requestContext())
  test.is(accepted.status, 200)
})

test('answers a save over a version saved meanwhile with a conflict', async () => {
  const cms = createCMS({schema: {Page}, workspaces: {main}})
  const db = new LocalDB(cms.config)
  const page = await db.create({type: Page, set: {title: 'Loaded'}})
  const base = await db.first({id: page._id, select: Entry.fileHash})
  await db.update({type: Page, id: page._id, set: {title: 'Saved meanwhile'}})
  const fileHash = await db.first({id: page._id, select: Entry.fileHash})
  let writes = 0
  const handle = createHandler({
    cms,
    db,
    remote(context) {
      return composeBackend(db, {
        async verify(): Promise<AuthedContext> {
          return {
            ...context,
            token: 'test',
            user: {roles: ['admin'], sub: 'admin'}
          }
        },
        async write(request) {
          writes += 1
          return db.write(request)
        }
      })
    }
  })

  const response = await handle(
    mutationRequest([
      {
        op: 'update',
        id: page._id,
        locale: null,
        status: 'published',
        base,
        set: {title: 'Stale'}
      }
    ]),
    requestContext()
  )

  test.is(response.status, 409)
  const body = await response.json()
  test.equal(body.conflict, {entryId: page._id, locale: null, fileHash})
  test.is(writes, 0)
})

test('serves the history of entries the user can read', async () => {
  const cms = createCMS({
    schema: {Page},
    workspaces: {main},
    roles: {
      reader: role('Reader', {
        permissions(policy) {
          policy.set({allow: {read: true}})
        }
      }),
      guest: role('Guest', {
        permissions() {}
      })
    }
  })
  const db = new LocalDB(cms.config)
  const about = await db.create({
    type: Page,
    workspace: 'main',
    root: 'pages',
    set: {title: 'About', path: 'about'}
  })
  const revisions: Array<Revision> = [
    {ref: 'abc', createdAt: 0, file: 'content/pages/about.json'}
  ]
  const record = {_id: about._id, _type: 'Page', _index: 'a0', title: 'Old'}
  const requested: Array<string> = []
  let roles = ['reader']
  const handle = createHandler({
    cms,
    db,
    remote(context) {
      return composeBackend({
        async verify(): Promise<AuthedContext> {
          return {...context, token: 'test', user: {roles, sub: 'ada'}}
        },
        async revisions(file) {
          requested.push(file)
          return revisions
        },
        async revisionData(file, ref) {
          requested.push(`${ref}:${file}`)
          return record
        }
      })
    }
  })
  const history = (query: string) =>
    handle(
      new Request(`http://localhost/api?action=history&${query}`, {
        headers: {accept: 'application/json'}
      }),
      requestContext()
    )

  const list = await history('file=content/pages/about.json')
  test.is(list.status, 200)
  test.equal(await list.json(), revisions)
  // A revision can hold the entry under a name it had before
  const renamed = await history('file=content/pages/old.json&revisionId=abc')
  test.is(renamed.status, 200)
  test.equal(await renamed.json(), record)

  roles = ['guest']
  test.is((await history('file=content/pages/about.json')).status, 401)
  test.is(
    (await history('file=content/pages/old.json&revisionId=abc')).status,
    401
  )
  test.equal(requested, [
    'content/pages/about.json',
    'abc:content/pages/old.json',
    'abc:content/pages/old.json'
  ])
})

test('serves no history for files outside of entries', async () => {
  const cms = createCMS({schema: {Page}, workspaces: {main}})
  const db = new LocalDB(cms.config)
  const requested: Array<string> = []
  const handle = createHandler({
    cms,
    db,
    remote(context) {
      return composeBackend({
        async verify(): Promise<AuthedContext> {
          return {...context, token: 'test', user: {roles: ['admin'], sub: 'a'}}
        },
        async revisions(file) {
          requested.push(file)
          return []
        },
        async revisionData(file) {
          requested.push(file)
          return {_id: 'x', _type: 'Page', _index: 'a0'}
        }
      })
    }
  })
  const history = (query: string) =>
    handle(
      new Request(`http://localhost/api?action=history&${query}`, {
        headers: {accept: 'application/json'}
      }),
      requestContext()
    )
  test.is((await history('file=content/pages/missing.json')).status, 404)
  test.is((await history('file=package.json&revisionId=abc')).status, 404)
  test.equal(requested, ['package.json'])
})

test('redirects an unbuilt nested media file to its preview', async () => {
  const mediaWorkspace = Config.workspace('Main', {
    source: 'content',
    mediaDir: 'public/media',
    roots: {media: Config.media()}
  })
  const cms = createCMS({schema: {}, workspaces: {main: mediaWorkspace}})
  const db = new LocalDB(cms.config)
  await db.sync()
  const library = await db.create({
    type: MediaLibrary,
    root: 'media',
    set: {title: 'Library', path: 'library'}
  })
  await db.create({
    type: MediaFile,
    root: 'media',
    parentId: library._id,
    set: {
      title: 'Image',
      path: 'image',
      extension: '.jpg',
      location: '/stored.jpg',
      previewUrl: 'https://uploads.alinea.cloud/preview.jpg'
    }
  })
  const handle = createHandler({
    cms,
    db,
    remote() {
      return composeBackend(db)
    }
  })

  const response = await handle(
    new Request('http://localhost/api?file=library/image.jpg'),
    {...requestContext(), isDev: false}
  )

  test.is(response.status, 307)
  test.is(
    response.headers.get('location'),
    'https://uploads.alinea.cloud/preview.jpg'
  )
  test.is(response.headers.get('cache-control'), 'private, no-store')
})

test('ignores previews in development', async () => {
  const mediaWorkspace = Config.workspace('Main', {
    source: 'content',
    mediaDir: 'public/media',
    roots: {media: Config.media()}
  })
  const cms = createCMS({schema: {}, workspaces: {main: mediaWorkspace}})
  const db = new LocalDB(cms.config)
  await db.sync()
  await db.create({
    type: MediaFile,
    root: 'media',
    set: {
      title: 'Image',
      path: 'image',
      extension: '.jpg',
      location: '/stored.jpg',
      previewUrl: 'https://uploads.alinea.cloud/preview.jpg'
    }
  })
  const handle = createHandler({
    cms,
    db,
    remote() {
      return composeBackend(db)
    }
  })

  const response = await handle(
    new Request('http://localhost/api?file=image.jpg'),
    requestContext()
  )

  test.is(response.status, 307)
  test.is(response.headers.get('location'), '/media/stored.jpg')
})

test('proxies database upload previews through the trusted file route', async () => {
  const mediaWorkspace = Config.workspace('Main', {
    source: 'content',
    roots: {media: Config.media()}
  })
  const cms = createCMS({schema: {}, workspaces: {main: mediaWorkspace}})
  const db = new LocalDB(cms.config)
  await db.sync()
  await db.create({
    type: MediaFile,
    root: 'media',
    set: {
      title: 'Image',
      path: 'image',
      extension: '.jpg',
      location: '/stored.jpg',
      previewUrl: 'http://localhost/api?action=upload&entryId=upload-1'
    }
  })
  const handle = createHandler({
    cms,
    db,
    remote() {
      return composeBackend(db, {
        async previewUpload(entryId) {
          test.is(entryId, 'upload-1')
          return new Response('image bytes', {
            headers: {
              'content-length': '11',
              'content-type': 'image/jpeg',
              etag: 'preview-etag'
            }
          })
        }
      })
    }
  })
  const response = await handle(
    new Request('http://localhost/api?file=image.jpg&delivery=proxy'),
    {...requestContext(), isDev: false}
  )

  test.is(response.status, 200)
  test.is(response.headers.get('content-type'), 'image/jpeg')
  test.is(response.headers.get('content-length'), '11')
  test.is(response.headers.get('etag'), 'preview-etag')
  test.is(response.headers.get('cache-control'), 'private, no-store')
  test.is(await response.text(), 'image bytes')
})

test('redirects a built media file to its public storage location', async () => {
  const mediaWorkspace = Config.workspace('Main', {
    source: 'content',
    mediaDir: 'public/media',
    roots: {media: Config.media()}
  })
  const cms = createCMS({schema: {}, workspaces: {main: mediaWorkspace}})
  const sourceDb = new LocalDB(cms.config)
  await sourceDb.create({
    type: MediaFile,
    root: 'media',
    set: {
      title: 'Guide',
      path: 'guide',
      extension: '.pdf',
      location: '/stored.pdf',
      previewUrl: 'https://uploads.example/preview.pdf'
    }
  })
  const db = new LocalDB(cms.config, sourceDb.source)
  await db.sync()
  const handle = createHandler({
    cms,
    db,
    remote() {
      return composeBackend(db)
    }
  })

  const response = await handle(
    new Request('http://localhost/api?file=guide.pdf'),
    requestContext()
  )

  test.is(response.status, 307)
  test.is(response.headers.get('location'), '/media/stored.pdf')
})

test('proxies built public media for the Next image optimizer', async () => {
  const mediaWorkspace = Config.workspace('Main', {
    source: 'content',
    mediaDir: 'public/media',
    roots: {media: Config.media()}
  })
  const cms = createCMS({schema: {}, workspaces: {main: mediaWorkspace}})
  const sourceDb = new LocalDB(cms.config)
  await sourceDb.create({
    type: MediaFile,
    root: 'media',
    set: {
      title: 'Image',
      path: 'image',
      extension: '.jpg',
      location: '/stored.jpg'
    }
  })
  const db = new LocalDB(cms.config, sourceDb.source)
  await db.sync()
  const handle = createHandler({
    cms,
    db,
    remote() {
      return composeBackend(db)
    }
  })
  const originalFetch = globalThis.fetch
  let requested: URL | undefined
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      requested = new URL(String(input))
      return new Response('image bytes', {
        headers: {'content-length': '11', 'content-type': 'image/jpeg'}
      })
    },
    {preconnect: originalFetch.preconnect}
  )

  try {
    const response = await handle(
      new Request('http://localhost/api?file=image.jpg&delivery=proxy'),
      requestContext()
    )

    test.is(requested?.href, 'http://localhost/media/stored.jpg')
    test.is(response.status, 200)
    test.is(response.headers.get('content-type'), 'image/jpeg')
    test.is(response.headers.get('content-length'), '11')
    test.is(await response.text(), 'image bytes')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('proxies built public media from the server of the build', async () => {
  const mediaWorkspace = Config.workspace('Main', {
    source: 'content',
    mediaDir: 'public/media',
    roots: {media: Config.media()}
  })
  const cms = createCMS({
    schema: {},
    workspaces: {main: mediaWorkspace},
    baseUrl: {production: 'https://example.com'}
  })
  const sourceDb = new LocalDB(cms.config)
  await sourceDb.create({
    type: MediaFile,
    root: 'media',
    set: {
      title: 'Image',
      path: 'image',
      extension: '.jpg',
      location: '/stored.jpg'
    }
  })
  const db = new LocalDB(cms.config, sourceDb.source)
  await db.sync()
  const handle = createHandler({
    cms,
    db,
    remote() {
      return composeBackend(db)
    }
  })
  const originalFetch = globalThis.fetch
  const requested: Array<string> = []
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      requested.push(String(input))
      return new Response('image bytes', {
        headers: {'content-type': 'image/jpeg'}
      })
    },
    {preconnect: originalFetch.preconnect}
  )
  const production = {
    apiKey: 'test',
    handlerUrl: new URL('https://example.com/api'),
    isDev: false
  }

  try {
    // A deployment serves the files of its build on the origin that reached
    // it, which is not necessarily the configured baseUrl (eg. a preview
    // deployment), while `next start` serves the files of its build locally
    for (const context of [
      production,
      {...production, publicUrl: new URL('http://localhost:3188')}
    ]) {
      const response = await handle(
        new Request(
          'https://preview-123.vercel.app/api?file=image.jpg&delivery=proxy'
        ),
        context
      )
      test.is(response.status, 200)
    }
    test.equal(requested, [
      'https://preview-123.vercel.app/media/stored.jpg',
      'http://localhost:3188/media/stored.jpg'
    ])
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('proxies an external preview before a file is built', async () => {
  const mediaWorkspace = Config.workspace('Main', {
    source: 'content',
    roots: {media: Config.media()}
  })
  const cms = createCMS({schema: {}, workspaces: {main: mediaWorkspace}})
  const db = new LocalDB(cms.config)
  await db.sync()
  await db.create({
    type: MediaFile,
    root: 'media',
    set: {
      title: 'Guide',
      path: 'guide',
      extension: '.pdf',
      location: '/guide.pdf',
      previewUrl: 'data:image/jpeg;base64,cHJldmlldw=='
    }
  })
  const handle = createHandler({
    cms,
    db,
    remote() {
      return composeBackend(db)
    }
  })

  const response = await handle(
    new Request('http://localhost/api?file=guide.pdf&delivery=proxy'),
    {...requestContext(), isDev: false}
  )

  test.is(response.status, 200)
  test.is(response.headers.get('content-type'), 'image/jpeg')
  test.is(response.headers.get('cache-control'), 'private, no-store')
  test.is(await response.text(), 'preview')
})

test('preserves legacy built locations without a media directory', async () => {
  const mediaWorkspace = Config.workspace('Main', {
    source: 'content',
    roots: {media: Config.media()}
  })
  const cms = createCMS({schema: {}, workspaces: {main: mediaWorkspace}})
  const sourceDb = new LocalDB(cms.config)
  await sourceDb.create({
    type: MediaFile,
    root: 'media',
    set: {
      title: 'Guide',
      path: 'guide',
      extension: '.pdf',
      location: '/stored.pdf'
    }
  })
  const db = new LocalDB(cms.config, sourceDb.source)
  await db.sync()
  const handle = createHandler({
    cms,
    db,
    remote() {
      return composeBackend(db)
    }
  })

  const response = await handle(
    new Request('http://localhost/api?file=guide.pdf'),
    requestContext()
  )

  test.is(response.status, 307)
  test.is(response.headers.get('location'), '/stored.pdf')
})

test('rejects oversized uploads before preparing a remote upload', async () => {
  const cms = createCMS({
    schema: {Page},
    workspaces: {main},
    maxUploadSize: 3
  })
  const db = new LocalDB(cms.config)
  let prepareCalls = 0
  const handle = createHandler({
    cms,
    db,
    remote(context) {
      return composeBackend({
        async verify(): Promise<AuthedContext> {
          return {
            ...context,
            token: 'test',
            user: {roles: ['admin'], sub: 'admin'}
          }
        },
        async prepareUpload() {
          prepareCalls += 1
          throw new Error('Should not prepare an oversized upload')
        }
      })
    }
  })

  const response = await handle(
    new Request('http://localhost/api?action=upload', {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json'
      },
      body: JSON.stringify({filename: 'large.jpg', size: 4})
    }),
    requestContext()
  )

  test.is(response.status, 413)
  test.is(prepareCalls, 0)
})

function userRequest(operation: string): Request {
  return new Request(
    `http://localhost/api?action=user&operation=${operation}`,
    {
      headers: {
        accept: 'application/json'
      }
    }
  )
}

function authStatusRequest(): Request {
  return new Request('http://localhost/api?auth=status', {
    headers: {
      accept: 'application/json'
    }
  })
}

function capabilitiesRequest(): Request {
  return new Request('http://localhost/api?action=capabilities', {
    headers: {
      accept: 'application/json'
    }
  })
}

function mutationRequest(mutations: Array<unknown>): Request {
  return new Request('http://localhost/api?action=mutate', {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json'
    },
    body: JSON.stringify(mutations)
  })
}

function resolveRequest(query: object): Request {
  return new Request('http://localhost/api?action=resolve', {
    method: 'POST',
    headers: {
      accept: 'application/json'
    },
    body: JSON.stringify(query)
  })
}

function requestContext(): RequestContext {
  return {
    apiKey: 'test',
    handlerUrl: new URL('http://localhost/api'),
    isDev: true
  }
}

test('fetches blobs from the remote once for every client that asks', async () => {
  const cms = createCMS({schema: {Page}, workspaces: {main}})
  const remoteDb = new LocalDB(cms.config)
  await remoteDb.create({type: Page, set: {title: 'Home'}})
  const tree = await remoteDb.source.getTree()
  const shas = tree
    .flat()
    .tree.filter(entry => entry.type === 'blob')
    .map(entry => entry.sha)
  let fetched = 0
  let treeRequests = 0
  const handle = createHandler({
    cms,
    db: new LocalDB(cms.config),
    remote(context) {
      return composeBackend(
        {
          getTreeIfDifferent(sha) {
            treeRequests += 1
            return remoteDb.getTreeIfDifferent(sha)
          },
          async *getBlobs(requested, options) {
            fetched += requested.length
            yield* remoteDb.getBlobs(requested, options)
          }
        },
        {
          async verify(): Promise<AuthedContext> {
            return {
              ...context,
              token: 'test',
              user: {roles: ['admin'], sub: 'admin'}
            }
          }
        }
      )
    }
  })
  // Dashboards in several tabs ask for the same changed content
  for (let client = 0; client < 3; client++) {
    const response = await handle(
      new Request('http://localhost/api?action=blob', {
        method: 'POST',
        headers: {'content-type': 'application/json'},
        body: JSON.stringify({shas})
      }),
      requestContext()
    )
    test.is(response.status, 200)
    const received = Array<string>()
    for await (const [sha] of decodeBlobSequence(response.body!))
      received.push(sha)
    test.equal(received, shas)
  }
  test.is(fetched, shas.length)
  // Once the instance has them, nothing asks the remote again
  test.is(treeRequests, 1)
})

test('answers a client behind it from its own tree', async () => {
  const cms = createCMS({schema: {Page}, workspaces: {main}})
  const remoteDb = new LocalDB(cms.config)
  const db = new LocalDB(cms.config)
  const behind = await db.sha
  const asked = Array<string>()
  const handle = createHandler({
    cms,
    db,
    remote(context) {
      return composeBackend(
        {
          getTreeIfDifferent(sha) {
            asked.push(sha)
            return remoteDb.getTreeIfDifferent(sha)
          },
          getBlobs: (shas, options) => remoteDb.getBlobs(shas, options)
        },
        {
          async verify(): Promise<AuthedContext> {
            return {
              ...context,
              token: 'test',
              user: {roles: ['admin'], sub: 'admin'}
            }
          }
        }
      )
    }
  })
  const get = (query: string) =>
    handle(
      new Request(`http://localhost/api?${query}`, {
        headers: {accept: 'application/json'}
      }),
      requestContext()
    ).then(response => response.json())
  const tree = (sha: string) => get(`action=tree&sha=${sha}`)

  const {_id: id} = await remoteDb.create({
    type: Page,
    set: {title: 'Edited'}
  })
  const edited = await remoteDb.sha
  test.is(await get('action=sha'), edited)

  // The remote is at this instance's revision: it sends no tree
  asked.length = 0
  test.is((await tree(behind)).sha, edited)
  test.equal(asked, [edited])

  // The edit is undone elsewhere: the client at that revision is current
  await remoteDb.remove(id)
  test.is(await remoteDb.sha, behind)
  test.is(await tree(behind), null)
})

test('serves current content when a read cannot sync with the remote', async () => {
  const cms = createCMS({
    schema: {Page},
    workspaces: {main},
    syncInterval: 0
  })
  const db = new LocalDB(cms.config)
  await db.sync()
  db.syncWith = async () => {
    throw new Error('Remote unavailable')
  }
  const handle = createHandler({
    cms,
    db,
    remote(context) {
      return composeBackend(db, {
        async verify(): Promise<AuthedContext> {
          return {
            ...context,
            token: 'test',
            user: {roles: ['admin'], sub: 'admin'}
          }
        }
      })
    }
  })
  const warn = console.warn
  const warnings: Array<string> = []
  console.warn = (message: string) => warnings.push(message)
  try {
    const response = await handle(resolveRequest({}), requestContext())
    test.is(response.status, 200)
    test.is(warnings.length, 1)
    test.ok(warnings[0]!.includes('Remote unavailable'))
  } finally {
    console.warn = warn
  }
})

test('answers reads with current content while a sync hangs', async () => {
  const cms = createCMS({
    schema: {Page},
    workspaces: {main},
    syncInterval: 0
  })
  const db = new LocalDB(cms.config)
  await db.sync()
  db.syncWith = () => new Promise(() => {})
  const handle = createHandler({
    cms,
    db,
    remote(context) {
      return composeBackend(db, {
        async verify(): Promise<AuthedContext> {
          return {
            ...context,
            token: 'test',
            user: {roles: ['admin'], sub: 'admin'}
          }
        }
      })
    }
  })
  const warn = console.warn
  const warnings: Array<string> = []
  console.warn = (message: string) => warnings.push(message)
  jest.useFakeTimers()
  try {
    const sha = new Request('http://localhost/api?action=sha', {
      headers: {accept: 'application/json'}
    })
    // The second resolve queues behind the hung sync of the first
    const requests = [resolveRequest({}), resolveRequest({}), sha]
    const statuses: Array<number> = []
    for (const request of requests)
      void handle(request, requestContext()).then(response =>
        statuses.push(response.status)
      )
    for (let tick = 0; tick < 20 && statuses.length < 3; tick++) {
      await new Promise(resolve => setImmediate(resolve))
      jest.advanceTimersByTime(syncWait)
    }
    test.equal(statuses, [200, 200, 200])
    test.ok(warnings.every(warning => warning.includes('Timed out')))
  } finally {
    jest.useRealTimers()
    console.warn = warn
  }
})

test('responds with the content sha after syncing', async () => {
  const cms = createCMS({schema: {Page}, workspaces: {main}})
  const remoteDb = new LocalDB(cms.config)
  await remoteDb.create({type: Page, set: {title: 'Home'}})
  const db = new LocalDB(cms.config)
  const handle = createHandler({
    cms,
    db,
    remote(context) {
      return composeBackend(remoteDb, {
        async verify(): Promise<AuthedContext> {
          return {
            ...context,
            token: 'test',
            user: {roles: ['admin'], sub: 'admin'}
          }
        }
      })
    }
  })

  const response = await handle(
    new Request('http://localhost/api?action=sha', {
      headers: {accept: 'application/json'}
    }),
    requestContext()
  )

  test.is(response.status, 200)
  const sha = await response.json()
  test.is(sha, await remoteDb.sha)
  test.is(sha, await db.sha)
})

test('answers a current tree request without syncing first', async () => {
  const cms = createCMS({schema: {Page}, workspaces: {main}})
  const remoteDb = new LocalDB(cms.config)
  await remoteDb.create({type: Page, set: {title: 'Home'}})
  const db = new LocalDB(cms.config)
  const before = await db.sha
  const handle = createHandler({
    cms,
    db,
    remote(context) {
      return composeBackend(remoteDb, {
        async verify(): Promise<AuthedContext> {
          return {
            ...context,
            token: 'test',
            user: {roles: ['admin'], sub: 'admin'}
          }
        }
      })
    }
  })
  const tree = async (sha: string) => {
    const response = await handle(
      new Request(`http://localhost/api?action=tree&sha=${sha}`, {
        headers: {accept: 'application/json', 'accept-encoding': 'gzip'}
      }),
      requestContext()
    )
    // The host compresses responses, see Handler
    test.is(response.headers.get('content-encoding'), null)
    return response.json()
  }

  test.is(await tree(await remoteDb.sha), null)
  test.is(await db.sha, before)
  test.is((await tree(before)).sha, await remoteDb.sha)
  test.is(await db.sha, await remoteDb.sha)
})

test('rejects unauthenticated sha requests like tree requests', async () => {
  const cms = createCMS({schema: {Page}, workspaces: {main}})
  const db = new LocalDB(cms.config)
  const handle = createHandler({
    cms,
    db,
    remote() {
      return composeBackend(db, {
        async verify(): Promise<AuthedContext> {
          throw new MissingCredentialsError('Missing user credentials')
        }
      })
    }
  })
  const request = (query: string) =>
    new Request(`http://localhost/api?${query}`, {
      headers: {accept: 'application/json'}
    })

  const tree = await handle(request('action=tree&sha=abc'), requestContext())
  const sha = await handle(request('action=sha'), requestContext())
  test.is(tree.status, 401)
  test.is(sha.status, 401)
})

test('refuses mutations from a dashboard built with another config', async () => {
  const cms = createCMS({
    schema: {Page},
    workspaces: {main}
  })
  const db = Object.assign(new LocalDB(cms.config), {
    async configFingerprint() {
      return 'deployed'
    }
  })
  let commits = 0
  let signedIn = true
  const handle = createHandler({
    cms,
    db,
    remote(context) {
      return composeBackend({
        async verify(): Promise<AuthedContext> {
          if (!signedIn)
            throw new MissingCredentialsError('Missing user credentials')
          return {
            ...context,
            token: 'test',
            user: {email: 'ada@example.com', roles: ['admin'], sub: 'ada'}
          }
        },
        async getTreeIfDifferent() {
          return undefined
        },
        async *getBlobs() {},
        async write(request) {
          commits++
          return {sha: request.intoSha}
        }
      })
    }
  })
  const request = (action: string, fingerprint?: string) =>
    new Request(`http://localhost/api?action=${action}`, {
      method: action === 'mutate' ? 'POST' : 'GET',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        ...(fingerprint ? {[configFingerprintHeader]: fingerprint} : {})
      },
      body: action === 'mutate' ? JSON.stringify([]) : undefined
    })

  const outdated = await handle(request('mutate', 'previous'), requestContext())
  test.is(outdated.status, 409)
  test.equal(await outdated.json(), {
    success: false,
    error: new OutdatedDashboardError().message,
    outdated: true
  })
  test.is(outdated.headers.get(configFingerprintHeader), 'deployed')
  test.is(commits, 0)

  const current = await handle(request('mutate', 'deployed'), requestContext())
  test.is(current.status, 200)
  test.is(commits, 1)

  // A client that does not send its config is not refused
  const unknown = await handle(request('mutate'), requestContext())
  test.is(unknown.status, 200)

  // Signing in again comes first
  signedIn = false
  const signedOut = await handle(
    request('mutate', 'previous'),
    requestContext()
  )
  test.is(signedOut.status, 401)
  signedIn = true

  // Reads answer, and tell an outdated dashboard
  const tree = await handle(
    request(`tree&sha=${await db.sha}`, 'previous'),
    requestContext()
  )
  test.is(tree.status, 200)
  test.is(tree.headers.get(configFingerprintHeader), 'deployed')
})

test('carries out due schedules with the api key, credited to who set them', async () => {
  const cms = createCMS({
    schema: {Page},
    workspaces: {main},
    enableDrafts: true,
    enableScheduling: true
  })
  const db = new LocalDB(cms.config)
  const writes = Array<{description: string; user?: User}>()
  const committedBy = Array<string | undefined>()
  const runs = Array<ScheduleRun>()
  const handle = createHandler({
    cms,
    db,
    remote(context) {
      return composeBackend(db, {
        async verify(request: Request): Promise<AuthedContext> {
          if (!request.headers.has('x-user'))
            throw new MissingCredentialsError('No user')
          return {
            ...context,
            token: 'test',
            user: {
              roles: ['admin'],
              sub: 'ada',
              name: 'Ada',
              email: 'ada@example.com'
            }
          }
        },
        async write(request) {
          writes.push({description: request.description, user: request.user})
          return db.write(request)
        },
        async logScheduleRun(run) {
          runs.unshift(run)
        },
        async lastScheduleRun() {
          return runs[0]
        }
      })
    },
    afterCommit({user}) {
      committedBy.push(user.email)
    }
  })
  const {_id: id} = await db.create({type: Page, set: {title: 'Home'}})
  await db.create({
    type: Page,
    id,
    status: 'draft',
    overwrite: true,
    set: {title: 'Home edited'}
  })
  const scheduled = mutationRequest([
    {
      op: 'schedule',
      id,
      locale: null,
      action: 'publish',
      at: new Date(Date.now() + 100).toISOString(),
      by: {name: 'Someone else', email: 'else@example.com'}
    }
  ])
  scheduled.headers.set('x-user', 'ada')
  test.is((await handle(scheduled, requestContext())).status, 200)
  const draft = await db.first({
    id,
    status: 'all',
    versionStatus: {in: ['draft']},
    select: Entry.publishAt
  })
  test.equal(draft?.by, {name: 'Ada', email: 'ada@example.com'})

  const run = () =>
    handle(
      new Request('http://localhost/api?action=schedule', {
        headers: {authorization: 'Bearer test'}
      }),
      {...requestContext(), isDev: false}
    )
  const early = await run()
  test.equal(await early.json(), {done: [], failed: []})

  await new Promise(resolve => setTimeout(resolve, 150))
  const response = await run()
  test.is(response.status, 200)
  const {done} = await response.json()
  test.equal(
    done.map((change: {id: string; action: string}) => change.action),
    ['publish']
  )
  const last = writes.at(-1)
  test.is(last?.description, '(scheduled publish) Home edited')
  test.is(last?.user?.email, 'ada@example.com')
  test.is(committedBy.at(-1), 'ada@example.com')
  const published = await db.first({id, select: Entry.title})
  test.is(published, 'Home edited')

  const unauthorized = await handle(
    new Request('http://localhost/api?action=schedule', {
      headers: {authorization: 'Bearer wrong'}
    }),
    {...requestContext(), isDev: false}
  )
  test.is(unauthorized.status, 401)

  // Each run is logged, the dashboard reads the last one
  test.is(runs.length, 2)
  const statusRequest = new Request(
    'http://localhost/api?action=scheduleStatus',
    {headers: {accept: 'application/json', 'x-user': 'ada'}}
  )
  const status = await (await handle(statusRequest, requestContext())).json()
  test.is(status.logged, true)
  test.is(status.lastRun.failed, 0)
  // Which entries it changed is left out, the user may not read them
  test.is(status.lastRun.done, undefined)
  test.is(runs[0].done[0].id, id)

  // A signed in user can't run it, only the api key
  const asUser = await handle(
    new Request('http://localhost/api?action=schedule', {
      headers: {'x-user': 'ada'}
    }),
    {...requestContext(), isDev: false}
  )
  test.is(asUser.status, 403)
})

test('a schedule that fails shows why on the entry', async () => {
  const cms = createCMS({
    schema: {Page},
    workspaces: {main},
    enableDrafts: true,
    enableScheduling: true
  })
  const db = new LocalDB(cms.config)
  const writes = Array<string>()
  const handle = createHandler({
    cms,
    db,
    remote(context) {
      return composeBackend(db, {
        async verify(): Promise<AuthedContext> {
          throw new MissingCredentialsError('No user')
        },
        async write(request) {
          if (request.description.startsWith('(scheduled publish)'))
            throw new Error('Repository is read only')
          writes.push(request.description)
          return db.write(request)
        }
      })
    }
  })
  const {_id: id} = await db.create({type: Page, set: {title: 'Home'}})
  await db.create({
    type: Page,
    id,
    status: 'draft',
    overwrite: true,
    set: {title: 'Home edited'}
  })
  const at = new Date(Date.now() + 100)
  await db.schedule({id, action: 'publish', at})
  await new Promise(resolve => setTimeout(resolve, 150))
  const run = () =>
    handle(
      new Request('http://localhost/api?action=schedule', {
        method: 'POST',
        headers: {authorization: 'Bearer test'}
      }),
      {...requestContext(), isDev: false}
    )
  const response = await run()
  test.is(response.status, 500)
  const {failed} = await response.json()
  test.is(failed[0].error, 'Repository is read only')
  test.equal(writes, ['(scheduled publish failed) Home edited'])
  const draft = await db.first({
    id,
    status: 'all',
    versionStatus: {in: ['draft']},
    select: Entry.publishAt
  })
  test.equal(draft, {at: at.toISOString(), error: 'Repository is read only'})
  // Failing again the same way commits nothing new
  test.is((await run()).status, 500)
  test.is(writes.length, 1)
})

test('the schedule action is off unless scheduling is enabled', async () => {
  const cms = createCMS({schema: {Page}, workspaces: {main}})
  const db = new LocalDB(cms.config)
  const handle = createHandler({
    cms,
    db,
    remote() {
      return composeBackend(db, {
        async verify(): Promise<AuthedContext> {
          throw new MissingCredentialsError('No user')
        }
      })
    }
  })
  const response = await handle(
    new Request('http://localhost/api?action=schedule', {
      headers: {authorization: 'Bearer test'}
    }),
    {...requestContext(), isDev: false}
  )
  test.is(response.status, 404)
})

test('manages share links of entries the user can edit', async () => {
  const cms = createCMS({
    schema: {Page},
    workspaces: {main},
    roles: {
      editor: role('Editor', {
        permissions(policy) {
          policy.set({allow: {read: true, update: true}})
        }
      }),
      reader: role('Reader', {
        permissions(policy) {
          policy.set({allow: {read: true}})
        }
      })
    }
  })
  const db = new LocalDB(cms.config)
  const about = await db.create({
    type: Page,
    workspace: 'main',
    root: 'pages',
    set: {title: 'About', path: 'about'}
  })
  let roles: Array<string> | undefined = ['editor']
  const shares = new MemoryShares()
  const handle = createHandler({
    cms,
    db,
    remote(context) {
      return composeBackend(db, shares, {
        async verify(): Promise<AuthedContext> {
          if (!roles) throw new MissingCredentialsError('No user')
          return {...context, token: 'test', user: {roles, sub: 'ada'}}
        }
      })
    }
  })
  const context = {...requestContext(), isDev: false}
  const share = (method: string, query = '', body?: object) =>
    handle(
      new Request(`http://localhost/api?action=share${query}`, {
        method,
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          authorization: 'Bearer test'
        },
        body: body && JSON.stringify(body)
      }),
      context
    )
  const target = {entryId: about._id, locale: null}
  const ofEntry = `&entryId=${about._id}`

  const created = await share('POST', '', target)
  test.is(created.status, 200)
  const link: EntryShare = await created.json()
  test.is(link.entryId, about._id)
  test.ok(link.id.length >= 24)
  // An entry has one link, asking again answers it
  test.equal(await (await share('POST', '', target)).json(), link)
  test.equal(await (await share('GET', ofEntry)).json(), link)

  // Users who can only read the entry see the link but can not change it
  roles = ['reader']
  test.equal(await (await share('GET', ofEntry)).json(), link)
  test.is((await share('POST', '&operation=remove', target)).status, 401)

  // The site looks the link up with its api key
  roles = undefined
  const opened = await (await share('GET', `&id=${link.id}`)).json()
  test.equal(opened.share, link)
  test.is(opened.entry.id, about._id)
  test.is((await share('GET', ofEntry)).status, 401)

  roles = ['editor']
  test.is((await share('POST', '&operation=remove', target)).status, 200)
  test.equal(await (await share('GET', ofEntry)).json(), null)
  roles = undefined
  test.equal(await (await share('GET', `&id=${link.id}`)).json(), null)
})

test('reports share links missing from a backend that does not store them', async () => {
  const cms = createCMS({schema: {Page}, workspaces: {main}})
  const db = new LocalDB(cms.config)
  const handle = createHandler({
    cms,
    db,
    remote() {
      return composeBackend(db, {
        async verify(): Promise<AuthedContext> {
          throw new MissingCredentialsError('No user')
        }
      })
    }
  })
  const capabilities = await handle(capabilitiesRequest(), requestContext())
  test.equal(await capabilities.json(), {users: false, shares: false})
  const request = new Request('http://localhost/api?action=share&id=abc', {
    headers: {accept: 'application/json', 'x-alinea-dev-key': 'test'}
  })
  test.is((await handle(request, requestContext())).status, 404)
})
