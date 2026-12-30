// Slack transport for a single local owner. No commands or raw user messages are executed.
// Socket Mode provides low-latency notifications. Only Web API history advances the cursor.
const MEMBERS = ['alpha', 'bravo', 'charlie']
const MAX = 28_000
const KINDS = ['assign', 'result', 'state', 'progress', 'ack']
const STAMP = /^\d{10}\.\d{6}$/
const obj = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const validBot = s => typeof s === 'string' && /^B[A-Z0-9]{2,30}$/.test(s)
const bad = (message, retryAfterMs = 0) => Object.assign(new Error(message), { retryAfterMs })
const check = (v, msg) => { if (!v) throw bad(msg) }

function checkConfig(c, full) {
  check(obj(c) && /^xoxb-[A-Za-z0-9_-]+$/.test(c.botToken), '请填写本机 Slack Bot Token')
  if (full || c.teamId) check(/^T[A-Z0-9]{2,30}$/.test(c.teamId), '工作区 ID 应以 T 开头')
  if (full || c.channelId) check(/^[CG][A-Z0-9]{2,30}$/.test(c.channelId), '私人频道 ID 应以 C 或 G 开头')
  if (!full) return
  check(/^xapp-[A-Za-z0-9_-]+$/.test(c.appToken), '请填写本机 Slack App Token')
  check(MEMBERS.includes(c.self) && obj(c.peers), '请设置本机成员身份和团队 Bot ID')
  const ids = MEMBERS.map(m => c.peers[m])
  check(ids.every(validBot) && new Set(ids).size === MEMBERS.length, '三位成员需要互不相同的 Slack Bot ID（B 开头）')
}

function validEnvelope(e) {
  return obj(e) && Object.keys(e).length === 7 &&
    typeof e.id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(e.id) &&
    typeof e.taskId === 'string' && /^T-[A-F0-9]{12}$/.test(e.taskId) && KINDS.includes(e.type) &&
    MEMBERS.includes(e.from) && MEMBERS.includes(e.to) && e.from !== e.to &&
    typeof e.at === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,6})?Z$/.test(e.at) &&
    Number.isFinite(Date.parse(e.at)) && obj(e.payload) &&
    Object.values(e.payload).every(x => ['string', 'boolean'].includes(typeof x) || Number.isFinite(x))
}

// A root message for each envelope lets an offline peer recover via conversations.history.
// Keep text below 4k. For larger envelopes, put individual pieces in 2.8k plain-text blocks.
function encode(envelope) {
  let data
  try { data = Buffer.from(JSON.stringify(envelope)) } catch { throw bad('Slack 消息无法编码') }
  check(data.length <= MAX, 'Slack 单封任务消息超过 28000 字节，请只传摘要和交付物引用')
  const e = JSON.parse(data)
  check(validEnvelope(e), 'Slack 任务消息格式无效')
  const header = ['CT1', e.from, e.to, e.taskId, e.type, e.id].join(' ')
  const body = data.toString('base64url')
  if (header.length + body.length < 3800) return { text: header + '\n' + body }
  const blocks = body.match(/.{1,2800}/g).map(text => ({ type: 'section', text: { type: 'plain_text', text, emoji: false } }))
  return { text: header, blocks }
}

function fromPeer(m, cfg) {
  return m?.type === 'message' && (!m.subtype || m.subtype === 'bot_message') &&
    !m.edited && !m.hidden && (!m.thread_ts || m.thread_ts === m.ts) &&
    (!m.channel || m.channel === cfg.channelId) && STAMP.test(m.ts) &&
    [m.team, m.team_id, m.source_team, m.bot_profile?.team_id].every(v => !v || v === cfg.teamId) &&
    (!m.bot_profile?.id || m.bot_profile.id === m.bot_id) &&
    MEMBERS.some(k => k !== cfg.self && cfg.peers[k] === m.bot_id)
}

function decode(msg, cfg) {
  if (!fromPeer(msg, cfg) || typeof msg.text !== 'string' || msg.text.length > 3800) return
  const lines = msg.text.split('\n')
  if (lines.length > 2) return
  const [header, inline] = lines
  const [prefix, from, to, task, type, id, ...extra] = header.split(' ')
  if (prefix !== 'CT1' || extra.length || to !== cfg.self || !MEMBERS.includes(from) || cfg.peers[from] !== msg.bot_id) return
  let body = inline
  if (body === undefined && Array.isArray(msg.blocks) && msg.blocks.length <= 14 &&
      msg.blocks.every(b => b?.type === 'section' && b.text?.type === 'plain_text' &&
        typeof b.text.text === 'string' && b.text.text.length <= 2800)) {
    body = msg.blocks.map(b => b.text.text).join('')
  }
  if (!body || !/^[A-Za-z0-9_-]+$/.test(body)) return
  const bytes = Buffer.from(body, 'base64url')
  if (bytes.length > MAX || bytes.toString('base64url') !== body) return
  try {
    const e = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    if (validEnvelope(e) && e.from === from && e.to === to && e.id === id && e.taskId === task && e.type === type) return e
  } catch { /* malformed channel message */ }
}

const API_ERRORS = new Set([
  'account_inactive', 'invalid_auth', 'not_authed', 'token_revoked', 'token_expired',
  'missing_scope', 'not_in_channel', 'channel_not_found', 'is_archived',
  'restricted_action', 'not_allowed_token_type', 'invalid_blocks', 'invalid_arguments',
  'invalid_app_token', 'invalid_token', 'msg_too_long', 'no_permission', 'app_not_configured_for_socket_mode'
])

function webAPI(config, io, signal) {
  const waitUntil = new Map()
  return async function api(method, params = {}) {
    const left = (waitUntil.get(method) || 0) - Date.now()
    if (left > 0) throw bad('Slack 限频，等待重试', left)
    const post = method === 'chat.postMessage'
    const auth = method === 'apps.connections.open' ? config.appToken : config.botToken
    let response, body
    try {
      response = await (io.fetch || globalThis.fetch)('https://slack.com/api/' + method, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
        headers: {
          Authorization: 'Bearer ' + auth,
          'Content-Type': post ? 'application/json; charset=utf-8' : 'application/x-www-form-urlencoded'
        },
        body: post ? JSON.stringify(params) : new URLSearchParams(params)
      })
      if (response.status !== 429) body = await response.json()
    } catch { throw bad('Slack ' + method + ' 未收到有效响应，请核对网络或等待重试') }
    if (response.status === 429 || body?.error === 'ratelimited' || body?.error === 'rate_limited') {
      const seconds = Number(response.headers.get('Retry-After'))
      const wait = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 60000
      waitUntil.set(method, Date.now() + wait)
      throw bad('Slack ' + method + ' 限频，请等待 ' + Math.ceil(wait / 1000) + ' 秒', wait)
    }
    if (!response.ok || body?.ok !== true) {
      // Neither remote errors nor websocket URLs should ever reach local logs.
      const reason = API_ERRORS.has(body?.error) ? body.error : '请求未成功'
      throw bad('Slack ' + method + ' · ' + reason)
    }
    return body
  }
}

async function verifyIdentity(c, api) {
  const r = await api('auth.test')
  check(validBot(r.bot_id) && /^T[A-Z0-9]{2,30}$/.test(r.team_id), 'Slack 未返回 Bot ID 或工作区 ID')
  check(!c.teamId || r.team_id === c.teamId, 'Slack 工作区与本机配置不匹配')
  const expected = c.peers?.[c.self]
  check(!expected || r.bot_id === expected, '本机令牌与指定 Slack Bot 身份不匹配')
  return { teamId: r.team_id, botId: r.bot_id, channelId: c.channelId || '' }
}

async function verifyChannel(c, api, teamId) {
  const { channel: ch } = await api('conversations.info', { channel: c.channelId })
  check(ch?.id === c.channelId && ch.is_private === true && !ch.is_im && !ch.is_mpim && !ch.is_archived &&
    !ch.is_shared && !ch.is_ext_shared && !ch.is_org_shared && !ch.is_pending_ext_shared &&
    (!ch.context_team_id || ch.context_team_id === teamId), 'Slack 需要同一工作区内未共享、未归档的私人频道')
  check(ch.is_member !== false, '请先将本机 Bot 加入指定私人频道')
}

// Read-only onboarding, also works before the three owners have exchanged their B IDs.
export async function verifySlack(config, io = {}) {
  checkConfig(config, false)
  const api = webAPI(config, io, new AbortController().signal)
  const identity = await verifyIdentity(config, api)
  if (config.channelId) {
    await verifyChannel(config, api, identity.teamId)
    await api('conversations.history', { channel: config.channelId, limit: 1 })
  }
  return identity
}

export function createSlack({ config, onMessage, onStatus = () => {}, getCursor = () => '', setCursor = () => {}, io = {} }) {
  const c = { ...config, peers: { ...config?.peers } }
  checkConfig(c, true)
  check(typeof onMessage === 'function', 'Slack 入站回调缺失')
  let run
  let nextSend = 0

  function start() {
    if (run) return
    const controller = new AbortController()
    const { signal } = controller
    const api = webAPI(c, io, signal)
    const alive = () => !signal.aborted
    const later = (fn, ms) => setTimeout(fn, Math.min(ms, 2_147_480_000))
    const seen = new Set()
    let ws, reconnect, poll, helloTimer, busy = false, hint = false, connected = false
    let retry = 1000, syncRetry = 2000, checkedAt = 0, checking, verified = false
    let outstanding = '', syncError = ''
    const status = (state, detail) => { if (alive()) onStatus({ state, detail }) }

    async function guard() {
      if (Date.now() - checkedAt >= 60000) {
        if (!checking) {
          checking = (async () => {
            if (!verified) await verifyIdentity(c, api)
            await verifyChannel(c, api, c.teamId)
            verified = true
            checkedAt = Date.now()
          })().finally(() => { checking = undefined })
        }
        await checking
      }
      check(alive(), 'Slack 已停止')
    }

    async function syncHistory() {
      await guard()
      const oldest = getCursor() || ''
      check(!oldest || STAMP.test(oldest), 'Slack 本地历史游标无效')
      const pending = []
      let latest = '', newest = ''
      do {
        const page = await api('conversations.history', {
          channel: c.channelId, limit: 100, ...(oldest && { oldest }), ...(latest && { latest })
        })
        if (!alive()) return
        check(Array.isArray(page.messages), 'Slack 历史列表格式无效')
        let last = latest
        for (const msg of page.messages) {
          check(STAMP.test(msg?.ts), 'Slack 历史消息缺少时间戳')
          if (msg.ts <= oldest || (latest && msg.ts >= latest)) continue
          if (!last || msg.ts < last) last = msg.ts
          if (!newest || msg.ts > newest) newest = msg.ts
          const e = decode(msg, c)
          if (e) pending.push({ ts: msg.ts, e })
        }
        if (!page.has_more && !page.response_metadata?.next_cursor) break
        check(last && last !== latest, 'Slack 历史分页未前进，已停止以防遗漏任务')
        latest = last
      } while (alive())

      pending.sort((a, b) => a.ts.localeCompare(b.ts))
      let saved = oldest
      for (const { ts, e } of pending) {
        if (!alive()) return
        const tag = e.from + ':' + e.id
        if (!seen.has(tag)) {
          try { await onMessage(e) } catch { throw bad('本地接收任务失败，已保留历史进度等待重试') }
          if (!alive()) return
          seen.add(tag)
          if (seen.size > 2000) seen.delete(seen.values().next().value)
        }
        saved = ts
        setCursor(saved)
      }
      if (!alive()) return
      if (newest > saved) setCursor(newest)
      if (outstanding <= (newest || saved)) outstanding = ''
    }

    // Only one history reader runs at once. Socket hints never advance the cursor by themselves.
    function schedule(delay) {
      if (!alive()) return
      clearTimeout(poll)
      poll = later(sync, delay)
    }

    async function sync() {
      if (!alive() || !verified) return
      if (busy) { hint = true; return }
      busy = true
      hint = false
      let delay
      try {
        await syncHistory()
        syncError = ''
        syncRetry = 2000
        if (connected && !hint && !outstanding) status('online', 'Slack 已连接，私人频道已同步')
        else if (connected) status('connecting', '正在核对新到的协作指令')
        delay = hint ? 350 : outstanding ? 3000 : 45000
        // A deleted or inaccessible event must not keep the client polling every 3 seconds.
        if (!hint) outstanding = ''
      } catch (e) {
        syncError = e.retryAfterMs !== undefined ? e.message : 'Slack 同步中止，请检查本地数据存储'
        status('retrying', syncError)
        delay = Math.max(syncRetry, e.retryAfterMs || 0)
        syncRetry = Math.min(syncRetry * 2, 60000)
      } finally {
        busy = false
        schedule(delay ?? 45000)
      }
    }

    function drop(reason, wait = 0) {
      if (!alive()) return
      clearTimeout(helloTimer)
      const old = ws
      ws = null
      connected = false
      if (old) { try { old.close() } catch {} }
      status('retrying', reason)
      clearTimeout(reconnect)
      reconnect = later(connect, Math.max(wait, retry))
      retry = Math.min(retry * 2, 60000)
    }

    async function connect() {
      if (!alive()) return
      status('connecting', '正在核对本机身份并连接 Slack')
      try {
        await guard()
        const res = await api('apps.connections.open')
        if (!alive()) return
        const url = new URL(res.url)
        check(url.protocol === 'wss:' && url.hostname.endsWith('.slack.com') && !url.username && !url.password,
          'Slack Socket 地址不受信任')
        const socket = new (io.WebSocket || WebSocket)(url.href)
        ws = socket
        helloTimer = later(() => drop('Slack 握手超时，正在重新连接'), 18000)
        socket.addEventListener('message', evt => {
          if (!alive() || ws !== socket) return
          let data
          try { data = JSON.parse(evt.data) } catch { return }
          if (!obj(data)) return
          if (data.type === 'hello') {
            clearTimeout(helloTimer)
            retry = 1000
            connected = true
            status(syncError ? 'retrying' : 'connecting', syncError || 'Slack 已连接，正在同步频道')
            schedule(0)
            return
          }
          if (data.type === 'disconnect') { drop('Slack 请求刷新连接'); return }
          if (typeof data.envelope_id !== 'string') return
          try { socket.send(JSON.stringify({ envelope_id: data.envelope_id })) }
          catch { drop('Slack 回执发送失败，正在重新连接'); return }
          const p = data.payload, m = p?.event
          if (data.type !== 'events_api' || p?.type !== 'event_callback' || p.team_id !== c.teamId ||
              m?.channel !== c.channelId || !fromPeer(m, c)) return
          if (m.ts > outstanding) outstanding = m.ts
          if (outstanding) status('connecting', '正在核对新到的协作指令')
          if (busy) hint = true
          else schedule(300)
        })
        for (const event of ['close', 'error']) socket.addEventListener(event, () => {
          if (ws === socket) drop('Slack 连接断开，正在重新连接')
        })
      } catch (e) {
        drop(e.retryAfterMs !== undefined ? e.message : 'Slack 连接未成功，正在重试', e.retryAfterMs)
      }
    }

    run = {
      stop() {
        controller.abort()
        clearTimeout(poll)
        clearTimeout(helloTimer)
        clearTimeout(reconnect)
        if (ws) { try { ws.close() } catch {} }
      },
      async send(e) {
        check(e?.from === c.self, '只能为本机 Bot 发送任务')
        const wire = encode(e)
        await guard()
        const left = nextSend - Date.now()
        if (left > 0) throw bad('Slack 频道发送间隔未到', left)
        nextSend = Date.now() + 1050
        const result = await api('chat.postMessage', {
          channel: c.channelId, ...wire, mrkdwn: false, unfurl_links: false, unfurl_media: false
        })
        check(result.channel === c.channelId && STAMP.test(result.ts) &&
          !result.response_metadata?.warnings?.includes('message_truncated'), 'Slack 未确认完整消息，请检查任务记录')
        return { ts: result.ts }
      }
    }
    void connect()
  }

  return {
    start,
    stop() {
      if (!run) return
      run.stop()
      run = null
      onStatus({ state: 'stopped', detail: 'Slack 已停止' })
    },
    async send(envelope) {
      check(run, 'Slack 尚未启动')
      return run.send(envelope)
    }
  }
}
