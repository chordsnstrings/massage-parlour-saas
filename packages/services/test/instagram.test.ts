import { createHmac } from 'node:crypto'
import {
  closeAllDbs,
  conversationMessages,
  conversations,
  instagramReplyQueue,
  socialAccounts,
  socialPosts,
  tenants,
  withTenant,
} from '@spa/db'
import { resetTestDatabase, testDbs } from '@spa/db/testing'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  applyAgentOutcome,
  authorizeUrl,
  claimDraft,
  claimInstagramAccount,
  clipBytes,
  connectInstagramAccount,
  constantTimeEqual,
  decryptSecret,
  deliverReply,
  dmWindowLeftMs,
  dmWindowOpen,
  encryptSecret,
  forgetInstagramUser,
  getThread,
  ingestInstagramWebhook,
  isMetaAccountInUse,
  listInbox,
  markConversationRead,
  metaConfig,
  metaSignature,
  PUBLISHING_NOTE,
  parseInstagramWebhook,
  parseSignedRequest,
  publicImageUrl,
  publishDueInstagramPosts,
  publishInstagramPost,
  refreshInstagramTokens,
  saveFacebookPage,
  saveInstagramConnection,
  scrubSecrets,
  signedState,
  signState,
  TAKEN_OVER_NOTE,
  verifyMetaSignature,
  verifyState,
} from '../src'

process.env.BETTER_AUTH_SECRET ??= 'test-secret-test-secret-test-secret'
const { platform, app } = testDbs()
const env = { META_APP_ID: 'app-1', META_APP_SECRET: 'shh-secret', META_WEBHOOK_VERIFY_TOKEN: 'verify-me' }
const base = { platform, app, env }
const IG = '17841400000000001'
const CUSTOMER = '6543210987654321'
const ids = {} as Record<string, string>
const t0 = new Date('2026-10-06T08:00:00Z')

const dm = (mid: string, text: string, at = t0) => ({
  object: 'instagram',
  entry: [
    {
      id: IG,
      time: Math.floor(at.getTime() / 1000),
      messaging: [
        {
          sender: { id: CUSTOMER },
          recipient: { id: IG },
          timestamp: at.getTime(),
          message: { mid, text },
        },
      ],
    },
  ],
})
const comment = (id: string, text: string, from = { id: '777', username: 'layla.dxb' }) => ({
  object: 'instagram',
  entry: [
    {
      id: IG,
      time: Math.floor(t0.getTime() / 1000),
      changes: [
        {
          field: 'comments',
          value: { id, text, from, media: { id: 'media-1', media_product_type: 'FEED' } },
        },
      ],
    },
  ],
})

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
type Call = { url: string; init?: RequestInit }
const fakeFetch = (route: (url: string, init?: RequestInit) => Response) => {
  const calls: Call[] = []
  const fn = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    calls.push({ url, init })
    return route(url, init)
  })
  return { fetch: fn as unknown as typeof fetch, calls }
}

beforeAll(async () => {
  await resetTestDatabase()
  const [a] = await platform.insert(tenants).values({ slug: 'ig-a', name: 'Serenity' }).returning()
  const [b] = await platform.insert(tenants).values({ slug: 'ig-b', name: 'Other' }).returning()
  ids.a = a!.id
  ids.b = b!.id
  await platform.insert(socialAccounts).values({
    tenantId: ids.a,
    platform: 'instagram',
    externalId: IG,
    username: 'serenity.spa',
    tokenEnc: encryptSecret('IGAAtoken-original'),
    tokenExpiresAt: new Date(t0.getTime() + 50 * 86_400_000),
    meta: { igUserId: IG, tokenIssuedAt: new Date(t0.getTime() - 10 * 86_400_000).toISOString() },
  })
})
afterAll(closeAllDbs)

describe('meta helpers', () => {
  it('reads config only when all env vars are set', () => {
    expect(metaConfig(env)).toEqual({ appId: 'app-1', appSecret: 'shh-secret', verifyToken: 'verify-me' })
    expect(metaConfig({ ...env, META_APP_SECRET: ' ' })).toBeNull()
    expect(metaConfig({})).toBeNull()
  })

  it('verifies X-Hub-Signature-256 (good / bad / missing)', () => {
    const body = JSON.stringify(dm('m1', 'hi'))
    const good = metaSignature(body, 'shh-secret')
    expect(verifyMetaSignature(body, good, 'shh-secret')).toBe(true)
    expect(verifyMetaSignature(body, good.toUpperCase().replace('SHA256', 'sha256'), 'shh-secret')).toBe(true)
    expect(verifyMetaSignature(`${body} `, good, 'shh-secret')).toBe(false)
    expect(verifyMetaSignature(body, metaSignature(body, 'other'), 'shh-secret')).toBe(false)
    expect(verifyMetaSignature(body, null, 'shh-secret')).toBe(false)
    expect(verifyMetaSignature(body, 'sha256=xyz', 'shh-secret')).toBe(false)
    expect(verifyMetaSignature(body, good, '')).toBe(false)
    // The Instagram app or the separate Facebook app (shared webhook URL): either secret may sign.
    expect(verifyMetaSignature(body, good, ['ig-secret', 'shh-secret'])).toBe(true)
    expect(verifyMetaSignature(body, good, ['ig-secret', 'fb-secret'])).toBe(false)
    expect(verifyMetaSignature(body, good, [])).toBe(false)
  })

  it('signs OAuth state and rejects tampering, other secrets and expiry', () => {
    const now = t0.getTime()
    const state = signState({ tenantId: 't-1', userId: 'u-1', nonce: 'n-1' }, 'secret', now)
    expect(verifyState(state, 'secret', now + 60_000)).toMatchObject({ t: 't-1', u: 'u-1', n: 'n-1' })
    expect(verifyState(state, 'other', now)).toBeNull()
    expect(verifyState(state, 'secret', now + 11 * 60_000)).toBeNull()
    const [payload, sig] = state.split('.')
    const forged = Buffer.from(JSON.stringify({ t: 't-2', u: 'u-1', n: 'n-1', exp: now + 1e6 })).toString(
      'base64url',
    )
    expect(verifyState(`${forged}.${sig}`, 'secret', now)).toBeNull()
    expect(verifyState(`${payload}.`, 'secret', now)).toBeNull()
    expect(verifyState('garbage', 'secret', now)).toBeNull()
    expect(verifyState(null, 'secret', now)).toBeNull()
    // R29: an expired but genuine state still names its spa (the callback returns there); forgeries never do.
    expect(signedState(state, 'secret')).toMatchObject({ t: 't-1', u: 'u-1', n: 'n-1' })
    expect(signedState(state, 'other')).toBeNull()
    expect(signedState(`${forged}.${sig}`, 'secret')).toBeNull()
  })

  it('builds the Instagram Login authorize URL', () => {
    const url = new URL(authorizeUrl({ appId: 'app-1', redirectUri: 'https://x.test/cb', state: 's' }))
    expect(url.origin + url.pathname).toBe('https://www.instagram.com/oauth/authorize')
    expect(url.searchParams.get('scope')).toBe(
      'instagram_business_basic,instagram_business_manage_messages,instagram_business_manage_comments,instagram_business_content_publish',
    )
    expect(url.searchParams.get('response_type')).toBe('code')
    expect(url.searchParams.get('redirect_uri')).toBe('https://x.test/cb')
  })

  it('ignores Page events (feed, Messenger) a connected Facebook Page sends to the shared webhook', () => {
    const page = (entry: Record<string, unknown>) => parseInstagramWebhook({ object: 'page', entry: [entry] })
    expect(
      page({ id: '1029', time: 1, changes: [{ field: 'feed', value: { item: 'comment', message: 'hi' } }] }),
    ).toEqual([])
    expect(
      page({
        id: '1029',
        time: 1,
        messaging: [{ sender: { id: '1' }, recipient: { id: '1029' }, message: { mid: 'm', text: 'hi' } }],
      }),
    ).toEqual([])
    expect(parseInstagramWebhook({ object: 'instagram', entry: [{ id: IG, standby: [{}] }] })).toEqual([])
    expect(parseInstagramWebhook('nope')).toEqual([])
  })

  it('parses DMs and comments, skipping echoes, reads and own replies', () => {
    const events = parseInstagramWebhook({
      object: 'instagram',
      entry: [
        {
          id: IG,
          time: 1_780_000_000,
          messaging: [
            {
              sender: { id: CUSTOMER },
              recipient: { id: IG },
              timestamp: 1_780_000_000_123,
              message: { mid: 'a', text: ' Hello ' },
            },
            {
              sender: { id: IG },
              recipient: { id: CUSTOMER },
              message: { mid: 'b', text: 'x', is_echo: true },
            },
            { sender: { id: CUSTOMER }, recipient: { id: IG }, read: { mid: 'a' } },
            {
              sender: { id: CUSTOMER },
              recipient: { id: IG },
              message: { mid: 'c', attachments: [{ type: 'image', payload: { url: 'https://x' } }] },
            },
            { sender: { id: CUSTOMER }, recipient: { id: IG }, message: { mid: 'd', is_deleted: true } },
          ],
          changes: [
            { field: 'comments', value: { id: 'c1', text: 'Lovely!', from: { id: '9', username: 'sara' } } },
            {
              field: 'comments',
              value: { id: 'c2', text: 'Thanks', from: { id: IG, username: 'serenity' } },
            },
            { field: 'mentions', value: { media_id: 'x' } },
          ],
        },
      ],
    })
    expect(events).toHaveLength(3)
    expect(events[0]).toMatchObject({
      kind: 'dm',
      accountId: IG,
      senderId: CUSTOMER,
      mid: 'a',
      text: 'Hello',
    })
    expect((events[0] as { at: Date }).at.getTime()).toBe(1_780_000_000_123)
    expect(events[1]).toMatchObject({ kind: 'dm', mid: 'c', text: '[image]' })
    expect(events[2]).toMatchObject({
      kind: 'comment',
      commentId: 'c1',
      fromUsername: 'sara',
      text: 'Lovely!',
    })
    expect(parseInstagramWebhook({ object: 'page', entry: [] })).toEqual([])
    expect(parseInstagramWebhook('nonsense')).toEqual([])
    expect(parseInstagramWebhook({ entry: [null, 1, { messaging: 'x' }] })).toEqual([])
  })

  it('verifies Meta signed_request payloads', () => {
    const payload = Buffer.from(JSON.stringify({ algorithm: 'HMAC-SHA256', user_id: IG })).toString(
      'base64url',
    )
    const sig = createHmac('sha256', 'shh-secret').update(payload).digest('base64url')
    expect(parseSignedRequest(`${sig}.${payload}`, 'shh-secret')).toMatchObject({ user_id: IG })
    expect(parseSignedRequest(`${sig}.${payload}`, 'nope')).toBeNull()
    expect(parseSignedRequest('x', 'shh-secret')).toBeNull()
    expect(parseSignedRequest(`${sig}.${payload}`, ['ig-secret', 'shh-secret'])).toMatchObject({
      user_id: IG,
    })
    expect(parseSignedRequest(`${sig}.${payload}`, ['ig-secret'])).toBeNull()
    // No secret configured never accepts (an empty key would otherwise verify anyone's HMAC).
    const unkeyed = createHmac('sha256', '').update(payload).digest('base64url')
    expect(parseSignedRequest(`${unkeyed}.${payload}`, [''])).toBeNull()
    expect(parseSignedRequest(`${unkeyed}.${payload}`, '')).toBeNull()
  })

  it('enforces the 24-hour window and DM byte limit', () => {
    expect(dmWindowOpen(t0, new Date(t0.getTime() + 23 * 3600_000))).toBe(true)
    expect(dmWindowOpen(t0, new Date(t0.getTime() + 24 * 3600_000))).toBe(false)
    expect(dmWindowOpen(null, t0)).toBe(false)
    expect(dmWindowLeftMs(t0, new Date(t0.getTime() + 3600_000))).toBe(23 * 3600_000)
    const arabic = 'مرحبا '.repeat(200)
    expect(new TextEncoder().encode(clipBytes(arabic)).length).toBeLessThanOrEqual(1000)
  })

  it('scrubs tokens, compares in constant time and only accepts https images', () => {
    expect(scrubSecrets('bad access_token=IGAAabc123 in url')).not.toContain('IGAAabc123')
    expect(scrubSecrets('token IGQVJabcdefghijklmnopqrstuvwxyz0123 leaked')).toContain('[redacted]')
    expect(constantTimeEqual('a', 'a')).toBe(true)
    expect(constantTimeEqual('a', 'b')).toBe(false)
    expect(constantTimeEqual(null, 'b')).toBe(false)
    expect(publicImageUrl('https://cdn.test/a.jpg')).toBe('https://cdn.test/a.jpg')
    expect(publicImageUrl('http://cdn.test/a.jpg')).toBeNull()
    expect(publicImageUrl('/api/media/x.jpg', 'https://app.spa.test')).toBe(
      'https://app.spa.test/api/media/x.jpg',
    )
    expect(publicImageUrl('/api/media/x.jpg', 'http://app.localhost:3000')).toBeNull()
    expect(publicImageUrl(undefined)).toBeNull()
  })
})

describe('ingest and replies', () => {
  it('stores DMs once per Meta id, for the owning spa only', async () => {
    const first = await ingestInstagramWebhook(dm('mid-1', 'How much is a 60 minute massage?'), base)
    expect(first).toHaveLength(1)
    expect(first[0]).toMatchObject({ tenantId: ids.a, channel: 'instagram_dm' })
    ids.conv = first[0]!.conversationId
    expect(await ingestInstagramWebhook(dm('mid-1', 'How much is a 60 minute massage?'), base)).toHaveLength(
      0,
    )
    const msgs = await withTenant(ids.a!, (tx) => tx.select().from(conversationMessages), app)
    expect(msgs).toHaveLength(1)
    // The AI turn is queued in the same transaction for the worker's instagram-reply job (live spa only).
    const queued = await withTenant(ids.a!, (tx) => tx.select().from(instagramReplyQueue), app)
    expect(queued.map((q) => q.messageId)).toEqual([first[0]!.messageId])
    expect(await withTenant(ids.b!, (tx) => tx.select().from(conversations), app)).toHaveLength(0)
    const [conv] = await withTenant(ids.a!, (tx) => tx.select().from(conversations), app)
    expect(conv).toMatchObject({ channel: 'instagram_dm', externalThreadId: CUSTOMER, mode: 'bot' })
    expect(conv!.lastCustomerMsgAt?.getTime()).toBe(t0.getTime())
    const other = { ...dm('mid-x', 'hi'), entry: [{ ...dm('mid-x', 'hi').entry[0]!, id: '1' }] }
    other.entry[0]!.messaging[0]!.recipient.id = '1'
    expect(await ingestInstagramWebhook(other, base)).toHaveLength(0)
  })

  it('stores comments as their own threads with the commenter username', async () => {
    const items = await ingestInstagramWebhook(comment('c-1', 'Do you do couples massage?'), base)
    expect(items).toHaveLength(1)
    const thread = await withTenant(ids.a!, (tx) => getThread(tx, items[0]!.conversationId), app)
    expect(thread?.conversation).toMatchObject({ channel: 'instagram_comment', participant: '@layla.dxb' })
    ids.comment = items[0]!.conversationId
  })

  it('sends a DM inside the window and records the Meta message id', async () => {
    const f = fakeFetch(() => json({ recipient_id: CUSTOMER, message_id: 'out-1' }))
    const r = await deliverReply(ids.a!, ids.conv!, 'A 60 minute massage is AED 350.', {
      ...base,
      sender: 'staff',
      fetch: f.fetch,
      now: new Date(t0.getTime() + 3600_000),
    })
    expect(r.ok).toBe(true)
    expect(f.calls).toHaveLength(1)
    expect(f.calls[0]!.url).toBe(`https://graph.instagram.com/v25.0/${IG}/messages`)
    expect(new Headers(f.calls[0]!.init?.headers).get('authorization')).toBe('Bearer IGAAtoken-original')
    expect(JSON.parse(String(f.calls[0]!.init?.body))).toEqual({
      recipient: { id: CUSTOMER },
      message: { text: 'A 60 minute massage is AED 350.' },
    })
    const [row] = await withTenant(
      ids.a!,
      (tx) => tx.select().from(conversationMessages).where(eq(conversationMessages.id, r.messageId)),
      app,
    )
    expect(row).toMatchObject({ direction: 'out', sender: 'staff', externalId: 'out-1', error: null })
  })

  it('never sends after 24 hours, without configuration, or on API errors — and never throws', async () => {
    const f = fakeFetch(() => json({ message_id: 'never' }))
    const late = await deliverReply(ids.a!, ids.conv!, 'Hello again', {
      ...base,
      sender: 'staff',
      fetch: f.fetch,
      now: new Date(t0.getTime() + 25 * 3600_000),
    })
    expect(late).toMatchObject({ ok: false, error: expect.stringMatching(/24 hours/) })
    const sandbox = await deliverReply(ids.a!, ids.conv!, 'Hello', {
      ...base,
      env: {},
      sender: 'staff',
      fetch: f.fetch,
    })
    expect(sandbox).toMatchObject({ ok: false, error: expect.stringMatching(/isn't set up/) })
    expect(f.calls).toHaveLength(0)

    const bad = fakeFetch(() =>
      json({ error: { message: 'Invalid OAuth access_token=IGAAtoken-original', code: 190 } }, 400),
    )
    const failed = await deliverReply(ids.a!, ids.comment!, 'Yes we do!', {
      ...base,
      sender: 'staff',
      fetch: bad.fetch,
      now: new Date(t0.getTime() + 3600_000),
    })
    expect(failed.ok).toBe(false)
    expect(bad.calls[0]!.url).toBe('https://graph.instagram.com/v25.0/c-1/replies')
    if (!failed.ok) expect(failed.error).not.toContain('IGAAtoken')
    const [acct] = await withTenant(ids.a!, (tx) => tx.select().from(socialAccounts), app)
    expect(acct!.status).toBe('expired')
    await withTenant(ids.a!, (tx) => tx.update(socialAccounts).set({ status: 'connected' }), app)

    const offline = fakeFetch(() => {
      throw new TypeError('fetch failed')
    })
    const down = await deliverReply(ids.a!, ids.comment!, 'Yes!', {
      ...base,
      sender: 'staff',
      fetch: offline.fetch,
      now: new Date(t0.getTime() + 3600_000),
    })
    expect(down).toMatchObject({ ok: false, error: expect.stringMatching(/Could not reach Instagram/) })
  })

  it('keeps one AI draft per thread in approve mode; autopilot falls back to a draft when it cannot send', async () => {
    await applyAgentOutcome(ids.a!, ids.conv!, { reply: 'First draft' }, 'approve', base)
    await applyAgentOutcome(
      ids.a!,
      ids.conv!,
      { reply: 'Second draft', handoff: 'complaint' },
      'approve',
      base,
    )
    let thread = await withTenant(ids.a!, (tx) => getThread(tx, ids.conv!), app)
    const drafts = thread!.messages.filter((m) => m.sender === 'ai_draft')
    expect(drafts.map((d) => d.text)).toEqual(['Second draft'])
    expect(thread!.conversation.mode).toBe('human')

    await withTenant(ids.a!, (tx) => tx.update(conversations).set({ mode: 'bot' }), app)
    const f = fakeFetch(() => json({ message_id: 'never' }))
    const r = await applyAgentOutcome(
      ids.a!,
      ids.conv!,
      { reply: 'Auto reply', flagged: 'rude' },
      'autopilot',
      {
        ...base,
        fetch: f.fetch,
        now: new Date(t0.getTime() + 30 * 3600_000),
      },
    )
    expect(r).toBe('drafted')
    expect(f.calls).toHaveLength(0)
    thread = await withTenant(ids.a!, (tx) => getThread(tx, ids.conv!), app)
    const draft = thread!.messages.find((m) => m.sender === 'ai_draft')
    expect(draft).toMatchObject({ text: 'Auto reply', error: expect.stringMatching(/24 hours/) })
    expect(thread!.conversation.flagged).toBe(true)
  })

  it('lists conversations with unread state and drafts', async () => {
    let list = await withTenant(ids.a!, (tx) => listInbox(tx, 'all'), app)
    expect(list).toHaveLength(2)
    const row = list.find((c) => c.id === ids.conv)!
    expect(row).toMatchObject({ unread: true, hasDraft: true, flagged: true })
    await withTenant(
      ids.a!,
      (tx) => markConversationRead(tx, ids.conv!, new Date(t0.getTime() + 60_000)),
      app,
    )
    list = await withTenant(ids.a!, (tx) => listInbox(tx, 'flagged'), app)
    expect(list.map((c) => [c.id, c.unread])).toEqual([[ids.conv, false]])
    expect(await withTenant(ids.b!, (tx) => listInbox(tx, 'all'), app)).toEqual([])
  })
})

describe('publishing and tokens', () => {
  const graph = () =>
    fakeFetch((url) => {
      if (url.endsWith('/media')) return json({ id: 'container-1' })
      if (url.includes('container-1?fields=status_code')) return json({ status_code: 'FINISHED' })
      if (url.endsWith('/media_publish')) return json({ id: 'ig-media-1' })
      return json({ error: { message: 'unexpected' } }, 404)
    })

  it('blocks non-https images and publishes approved posts', async () => {
    const [httpPost] = await platform
      .insert(socialPosts)
      .values({
        tenantId: ids.a!,
        platform: 'instagram',
        caption: 'Calm',
        status: 'scheduled',
        media: [{ url: 'http://insecure.test/a.jpg' }],
      })
      .returning()
    const f = graph()
    const blocked = await publishInstagramPost(ids.a!, httpPost!.id, { ...base, fetch: f.fetch })
    expect(blocked).toMatchObject({ ok: false, error: expect.stringMatching(/https/) })
    expect(f.calls).toHaveLength(0)

    const [post] = await platform
      .insert(socialPosts)
      .values({
        tenantId: ids.a!,
        platform: 'instagram',
        caption: 'Weekday calm ✨',
        status: 'scheduled',
        media: [{ url: 'https://cdn.test/post.jpg' }],
      })
      .returning()
    const r = await publishInstagramPost(ids.a!, post!.id, { ...base, fetch: f.fetch, sleep: async () => {} })
    expect(r).toEqual({ ok: true, externalId: 'ig-media-1' })
    expect(JSON.parse(String(f.calls[0]!.init?.body))).toEqual({
      image_url: 'https://cdn.test/post.jpg',
      caption: 'Weekday calm ✨',
    })
    const [row] = await platform.select().from(socialPosts).where(eq(socialPosts.id, post!.id))
    expect(row).toMatchObject({ status: 'published', externalId: 'ig-media-1', error: null })
    expect(await publishInstagramPost(ids.a!, post!.id, { ...base, fetch: f.fetch })).toMatchObject({
      ok: false,
    })
  })

  it('marks API failures as failed and publishes due scheduled posts from the job', async () => {
    const [due] = await platform
      .insert(socialPosts)
      .values({
        tenantId: ids.a!,
        platform: 'instagram',
        caption: 'Due now',
        status: 'scheduled',
        scheduledAt: new Date(t0.getTime() - 60_000),
        media: [{ url: 'https://cdn.test/due.jpg' }],
      })
      .returning()
    await platform.insert(socialPosts).values({
      tenantId: ids.a!,
      platform: 'instagram',
      caption: 'Later',
      status: 'scheduled',
      scheduledAt: new Date(t0.getTime() + 86_400_000),
      media: [{ url: 'https://cdn.test/later.jpg' }],
    })
    const failing = fakeFetch(() =>
      json({ error: { message: 'Only photo or video can be accepted', code: 9004 } }, 400),
    )
    const job = await publishDueInstagramPosts({
      ...base,
      now: t0,
      fetch: failing.fetch,
      sleep: async () => {},
    })
    // the earlier http:// post is still "scheduled" without a date → not due; the due one fails
    expect(job).toMatchObject({ attempted: 1, failed: 1 })
    const [row] = await platform.select().from(socialPosts).where(eq(socialPosts.id, due!.id))
    expect(row).toMatchObject({ status: 'failed', error: expect.stringMatching(/Only photo/) })
    expect(await publishDueInstagramPosts({ ...base, env: {}, now: t0 })).toMatchObject({ attempted: 0 })
  })

  it('refreshes tokens older than 7 days and leaves fresh ones alone', async () => {
    const f = fakeFetch((url) =>
      url.startsWith('https://graph.instagram.com/refresh_access_token')
        ? json({ access_token: 'IGAAtoken-refreshed', token_type: 'bearer', expires_in: 5_184_000 })
        : json({ error: { message: 'unexpected' } }, 404),
    )
    expect(await refreshInstagramTokens({ ...base, fetch: f.fetch, now: t0 })).toMatchObject({ refreshed: 1 })
    expect(f.calls[0]!.url).toContain('grant_type=ig_refresh_token')
    const [acct] = await platform.select().from(socialAccounts).where(eq(socialAccounts.tenantId, ids.a!))
    expect(decryptSecret(acct!.tokenEnc!)).toBe('IGAAtoken-refreshed')
    expect(acct!.meta.tokenIssuedAt).toBe(t0.toISOString())
    expect(await refreshInstagramTokens({ ...base, fetch: f.fetch, now: t0 })).toMatchObject({ refreshed: 0 })
    expect(f.calls).toHaveLength(1)
  })
})

describe('races, ordering and billing status', () => {
  const later = new Date(t0.getTime() + 2 * 3600_000)
  const draftOf = async () =>
    (await withTenant(ids.a!, (tx) => getThread(tx, ids.conv!), app))!.messages.filter(
      (m) => m.sender === 'ai_draft',
    )

  it('keeps an autopilot reply as a draft when staff took the thread over during the AI turn', async () => {
    await withTenant(
      ids.a!,
      (tx) =>
        tx
          .update(conversations)
          .set({ mode: 'human', flagged: false })
          .where(eq(conversations.id, ids.conv!)),
      app,
    )
    const f = fakeFetch(() => json({ message_id: 'never' }))
    const r = await applyAgentOutcome(ids.a!, ids.conv!, { reply: 'Bot reply' }, 'autopilot', {
      ...base,
      fetch: f.fetch,
      now: later,
    })
    expect(r).toBe('drafted')
    expect(f.calls).toHaveLength(0)
    expect(await draftOf()).toEqual([expect.objectContaining({ text: 'Bot reply', error: TAKEN_OVER_NOTE })])
  })

  it('claims a draft once, moves it to "now" when sent, and refuses staff DMs over the byte limit', async () => {
    const [draft] = await draftOf()
    const claim = await withTenant(ids.a!, (tx) => claimDraft(tx, draft!.id, 'Bot reply'), app)
    expect(claim).toMatchObject({ messageId: draft!.id, sender: 'bot', edited: false })
    expect(await withTenant(ids.a!, (tx) => claimDraft(tx, draft!.id, 'Bot reply'), app)).toBeNull()
    const f = fakeFetch(() => json({ message_id: 'out-approved' }))
    const r = await deliverReply(ids.a!, ids.conv!, 'Bot reply', {
      ...base,
      sender: 'bot',
      messageId: draft!.id,
      fetch: f.fetch,
      now: later,
    })
    expect(r).toEqual({ ok: true, messageId: draft!.id })
    const [row] = await withTenant(
      ids.a!,
      (tx) => tx.select().from(conversationMessages).where(eq(conversationMessages.id, draft!.id)),
      app,
    )
    expect(row).toMatchObject({ sender: 'bot', error: null, externalId: 'out-approved' })
    expect(row!.createdAt.getTime()).toBe(later.getTime())

    const arabic = 'ي'.repeat(600) // 600 characters, 1,200 bytes
    await expect(
      deliverReply(ids.a!, ids.conv!, arabic, { ...base, sender: 'staff', fetch: f.fetch, now: later }),
    ).rejects.toThrow(/Too long for an Instagram DM/)
    await withTenant(
      ids.a!,
      (tx) =>
        tx.insert(conversationMessages).values({
          tenantId: ids.a!,
          conversationId: ids.conv!,
          direction: 'out',
          sender: 'ai_draft',
          text: 'Another draft',
        }),
      app,
    )
    const [next] = await draftOf()
    await expect(withTenant(ids.a!, (tx) => claimDraft(tx, next!.id, arabic), app)).rejects.toThrow(
      /Too long/,
    )
    expect((await draftOf()).map((d) => d.id)).toEqual([next!.id]) // still a draft
    expect(f.calls).toHaveLength(1)
  })

  it('skips a post another request is publishing; an interrupted claim can be published by hand', async () => {
    const [post] = await platform
      .insert(socialPosts)
      .values({
        tenantId: ids.a!,
        platform: 'instagram',
        caption: 'Claimed',
        status: 'failed',
        error: PUBLISHING_NOTE,
        publishedAt: new Date(t0.getTime() - 60_000),
        media: [{ url: 'https://cdn.test/claimed.jpg' }],
      })
      .returning()
    const f = fakeFetch((url) => {
      if (url.endsWith('/media')) return json({ id: 'container-1' })
      if (url.includes('container-1?fields=status_code')) return json({ status_code: 'FINISHED' })
      if (url.endsWith('/media_publish')) return json({ id: 'ig-media-2' })
      return json({ error: { message: 'unexpected' } }, 404)
    })
    expect(await publishInstagramPost(ids.a!, post!.id, { ...base, fetch: f.fetch, now: t0 })).toMatchObject({
      ok: false,
      error: expect.stringMatching(/right now/),
    })
    expect(f.calls).toHaveLength(0)
    const r = await publishInstagramPost(ids.a!, post!.id, {
      ...base,
      fetch: f.fetch,
      now: new Date(t0.getTime() + 5 * 60_000),
      sleep: async () => {},
    })
    expect(r).toEqual({ ok: true, externalId: 'ig-media-2' })
    const [row] = await platform.select().from(socialPosts).where(eq(socialPosts.id, post!.id))
    expect(row).toMatchObject({ status: 'published', error: null, externalId: 'ig-media-2' })
  })

  it('stores messages for spas that are not live but gives them no AI turn, and skips their posts', async () => {
    await platform.update(tenants).set({ status: 'suspended' }).where(eq(tenants.id, ids.a!))
    try {
      expect(await ingestInstagramWebhook(dm('mid-suspended', 'Hello?'), base)).toHaveLength(0)
      const stored = await withTenant(
        ids.a!,
        (tx) =>
          tx.select().from(conversationMessages).where(eq(conversationMessages.externalId, 'mid-suspended')),
        app,
      )
      expect(stored).toHaveLength(1)
      await platform.insert(socialPosts).values({
        tenantId: ids.a!,
        platform: 'instagram',
        caption: 'Due while suspended',
        status: 'scheduled',
        scheduledAt: new Date(t0.getTime() - 60_000),
        media: [{ url: 'https://cdn.test/s.jpg' }],
      })
      const f = fakeFetch(() => json({ id: 'never' }))
      expect(
        await publishDueInstagramPosts({ ...base, now: t0, fetch: f.fetch, sleep: async () => {} }),
      ).toMatchObject({ attempted: 0 })
      const weekLater = new Date(t0.getTime() + 8 * 86_400_000) // token would be due for a refresh
      expect(await refreshInstagramTokens({ ...base, fetch: f.fetch, now: weekLater })).toMatchObject({
        refreshed: 0,
      })
      expect(f.calls).toHaveLength(0)
    } finally {
      await platform.update(tenants).set({ status: 'active' }).where(eq(tenants.id, ids.a!))
    }
  })

  it('forgets an account by its app-scoped id too', async () => {
    await withTenant(
      ids.b!,
      (tx) =>
        saveInstagramConnection(tx, ids.b!, {
          igUserId: '17841400000000002',
          appUserId: 'app-scoped-9',
          accessToken: 'IGAAtoken-b',
          expiresIn: 5_184_000,
          scopes: [],
          webhooks: 'subscribed',
        }),
      app,
    )
    expect(await forgetInstagramUser('app-scoped-9', base)).toBe(1)
    const [acct] = await withTenant(ids.b!, (tx) => tx.select().from(socialAccounts), app)
    expect(acct).toMatchObject({ status: 'disconnected', tokenEnc: null, meta: {}, username: null })
    expect(await forgetInstagramUser('no-such-user', base)).toBe(0)
  })
})

// R29: one spa per Meta account, race-proof (advisory lock + cross-tenant partial unique indexes).
describe('one spa per Instagram account / Facebook Page', () => {
  const conn = (igUserId: string, token = 'IGAAtoken-r29') => ({
    igUserId,
    username: `acct.${igUserId.slice(-3)}`,
    accessToken: token,
    expiresIn: 5_184_000,
    scopes: [],
    webhooks: 'subscribed' as const,
  })
  const page = (id: string, igId: string | null) => ({
    page: {
      id,
      name: `Page ${id}`,
      accessToken: `EAApage-${id}`,
      tasks: [],
      instagram: igId ? { id: igId, username: `fb.${igId.slice(-3)}` } : null,
    },
    info: null,
    webhooks: 'subscribed' as const,
  })
  const spa = async (slug: string) =>
    (await platform.insert(tenants).values({ slug, name: slug }).returning())[0]!.id
  const connected = async (igUserId: string) =>
    (await platform.select().from(socialAccounts).where(eq(socialAccounts.externalId, igUserId))).filter(
      (r) => r.status === 'connected',
    )

  it('refuses an account another spa has; the owner can reconnect it', async () => {
    expect(await connectInstagramAccount(ids.b!, conn(IG), base)).toBe('in_use')
    expect(await connectInstagramAccount(ids.a!, conn(IG, 'IGAAtoken-original'), base)).toBe('connected')
    expect((await connected(IG)).map((r) => r.tenantId)).toEqual([ids.a])
  })

  it('two spas connecting the same account at once: exactly one wins', async () => {
    const [c, d] = [await spa('r29-race-c'), await spa('r29-race-d')]
    const X = '17841400000000901'
    const results = await Promise.all([
      connectInstagramAccount(c, conn(X), base),
      connectInstagramAccount(d, conn(X), base),
    ])
    expect([...results].sort()).toEqual(['connected', 'in_use'])
    expect(await connected(X)).toHaveLength(1)
  })

  it('Instagram Login in one spa vs a Facebook Page linked to the same account in another, at once', async () => {
    const [e, f] = [await spa('r29-cross-e'), await spa('r29-cross-f')]
    const Y = '17841400000000902'
    // Spa e holds the lock and is mid-save; spa f's Page connect starts meanwhile and must wait, then see e's row.
    let other: Promise<'saved' | 'in_use'> | undefined
    await withTenant(
      e,
      async (tx) => {
        await claimInstagramAccount(tx, e, Y, base)
        other = saveFacebookPage(f, page('9000001', Y), base)
        await new Promise((r) => setTimeout(r, 300))
        await saveInstagramConnection(tx, e, conn(Y))
      },
      app,
    )
    expect(await other).toBe('in_use')
    const holders = (await platform.select().from(socialAccounts)).filter(
      (r) => r.status === 'connected' && (r.externalId === Y || r.meta.igUserId === Y),
    )
    expect(holders.map((r) => r.tenantId)).toEqual([e])
    // And the other way round: a Page holds the account, an Instagram Login connect elsewhere is refused.
    const Z = '17841400000000904'
    expect(await saveFacebookPage(f, page('9000006', Z), base)).toBe('saved')
    expect(await connectInstagramAccount(e, conn(Z), base)).toBe('in_use')
  })

  it('one Page per spa, and the indexes catch what slips past a check', async () => {
    const [g, h] = [await spa('r29-page-g'), await spa('r29-page-h')]
    const results = await Promise.all([
      saveFacebookPage(g, page('9000002', null), base),
      saveFacebookPage(h, page('9000002', null), base),
    ])
    expect([...results].sort()).toEqual(['in_use', 'saved'])
    // A direct write past the checks (e.g. a reconnect elsewhere) hits the unique index → "in use".
    const i = await spa('r29-page-i')
    const err = await platform
      .insert(socialAccounts)
      .values({ tenantId: i, platform: 'facebook', externalId: '9000002', status: 'connected' })
      .catch((e: unknown) => e)
    expect(isMetaAccountInUse(err)).toBe(true)
    // Two connected Pages linked to the same Instagram account → the igUserId index.
    const linked = {
      platform: 'facebook' as const,
      status: 'connected',
      meta: { igUserId: '17841400000000903' },
    }
    await platform.insert(socialAccounts).values({ tenantId: g, externalId: '9000004', ...linked })
    const err2 = await platform
      .insert(socialAccounts)
      .values({ tenantId: h, externalId: '9000005', ...linked })
      .catch((e: unknown) => e)
    expect(isMetaAccountInUse(err2)).toBe(true)
    // Disconnected and pending rows never count.
    await platform
      .insert(socialAccounts)
      .values({ tenantId: i, platform: 'facebook', externalId: '9000002', status: 'disconnected' })
  })
})
