// Minimal stand-in for npm:@supabase/supabase-js used by edge-function tests.
// Behaviour is driven by globalThis.__supabaseMock, set by each test.
function query(table, state) {
  const filters = {}
  let limit = Infinity
  const matching = () => (state.tables[table] ?? []).filter((r) => Object.entries(filters).every(([k, v]) => r[k] === v)).slice(0, limit)
  const builder = {
    select: () => builder,
    eq: (column, value) => { filters[column] = value; return builder },
    limit: (n) => { limit = n; return builder },
    // update(values).eq(...) records the change in state.updates.
    update: (values) => ({
      eq: async (column, value) => {
        ;(state.updates ??= []).push({ table, values, where: { [column]: value } })
        return { data: null, error: null }
      },
    }),
    // Like PostgREST: more than one matching row is an error with no data.
    maybeSingle: async () => {
      const rows = matching()
      return rows.length > 1
        ? { data: null, error: { message: 'JSON object requested, multiple (or no) rows returned' } }
        : { data: rows[0] ?? null, error: null }
    },
    // Awaiting the builder itself returns every matching row.
    then: (resolve, reject) => Promise.resolve({ data: matching(), error: null }).then(resolve, reject),
  }
  return builder
}

export function createClient(_url, key, options = {}) {
  const state = globalThis.__supabaseMock
  const isAdmin = key === 'service-role-key'
  const authHeader = options.global?.headers?.Authorization ?? ''
  return {
    auth: {
      getUser: async (token) => {
        const user = state.users[token]
        return user ? { data: { user }, error: null } : { data: { user: null }, error: { message: 'invalid' } }
      },
      verifyOtp: async (params) => {
        ;(state.authCalls ??= []).push({ name: 'verifyOtp', params, isAdmin })
        return { data: { session: { access_token: 'impersonated-access', refresh_token: 'impersonated-refresh' }, user: { id: 'target' } }, error: null }
      },
      // Service-role Auth admin API: records each call.
      admin: {
        createUser: async (params) => {
          ;(state.authCalls ??= []).push({ name: 'createUser', params, isAdmin })
          return { data: { user: { id: 'new-user', email: params.email } }, error: null }
        },
        generateLink: async (params) => {
          ;(state.authCalls ??= []).push({ name: 'generateLink', params, isAdmin })
          return { data: { properties: { hashed_token: 'hashed' } }, error: null }
        },
      },
    },
    from: (table) => {
      if (!isAdmin && !state.users[authHeader.replace(/^Bearer\s+/i, '')]) throw new Error('user client without session')
      return query(table, state)
    },
    rpc: async (name, args) => {
      state.rpcCalls.push({ name, args, isAdmin })
      if (state.rpcHandlers?.[name]) return state.rpcHandlers[name](args, { isAdmin })
      return state.rpcResult ?? { data: { sent_at: '2026-10-06T00:00:00Z' }, error: null }
    },
    // Storage signing: records each call; state.storageHandler may override.
    storage: {
      from: (bucket) => ({
        createSignedUrls: async (paths, expiresIn) => {
          ;(state.storageCalls ??= []).push({ bucket, paths, expiresIn, isAdmin })
          if (state.storageHandler) return state.storageHandler(bucket, paths, expiresIn)
          return { data: paths.map((path) => ({ path, signedUrl: `https://signed.example.test/${bucket}/${path}?ttl=${expiresIn}`, error: null })), error: null }
        },
      }),
    },
  }
}
