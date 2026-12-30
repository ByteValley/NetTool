// Egern 原生入口：把 ctx 适配成 Surge 风格的 $request/$httpClient/$persistentStore/$notification/$done。
// 参数来自模块 env_schema → ctx.env；没有填写的项目回退到持久化存储，再回退到上游默认值。
const ENV_TO_STORE = {
  NOTIFY: 'ScriptHub通知',
  HTTP_TIMEOUT: 'Parser_http_timeout',
  BODY_MAX: 'Parser_body_max',
  ICON_RANDOM: '启用插件随机图标',
  ICON_REPLACE: '替换原始插件图标',
  ICON_SET: '插件随机图标合集',
}
function plainHeaders(headers) {
  const out = {}
  if (!headers) return out
  const put = (k, v) => {
    if (v != null && typeof v !== 'function') out[String(k).toLowerCase()] = Array.isArray(v) ? v.join(', ') : String(v)
  }
  try {
    if (typeof headers.entries === 'function') {
      for (const [k, v] of headers.entries()) put(k, v)
      return out
    }
    if (typeof headers.forEach === 'function') {
      headers.forEach((v, k) => put(k, v))
      return out
    }
  } catch { /* 退回按键读取 */ }
  for (const k of Object.keys(headers)) put(k, headers[k])
  return out
}
function toResponse(ctx, value) {
  const response = value?.response
  if (!response) return ctx.respond({ status: 500, headers: { 'Content-Type': 'text/plain; charset=utf-8' }, body: 'Script Hub: 脚本没有返回内容' })
  const headers = {}
  // 正文已经解码，不能再带上原来的编码与长度
  for (const [k, v] of Object.entries(response.headers || {})) {
    if (v != null && !/^(content-encoding|content-length|transfer-encoding)$/i.test(k)) headers[k] = String(v)
  }
  return ctx.respond({ status: Number(response.status) || 200, headers, body: response.body ?? '' })
}

async function runUpstream(ctx) {
  const env = ctx.env || {}
  const settings = {}
  for (const [key, storeKey] of Object.entries(ENV_TO_STORE)) {
    const value = env[key] == null ? '' : String(env[key]).trim()
    if (value) settings[storeKey] = value
  }
  const $request = { url: String(ctx.request.url), method: String(ctx.request.method || 'GET'), headers: plainHeaders(ctx.request.headers) }
  let $environment = { language: 'zh-Hans', system: 'iOS', 'surge-build': '2806', 'surge-version': '5.20.0' }
  const $persistentStore = {
    read(key) {
      if (settings[key] !== undefined) return settings[key]
      try { return ctx.storage.get(String(key)) ?? null } catch { return null }
    },
    write(value, key) {
      try { ctx.storage.set(String(key), String(value)); return true } catch { return false }
    },
  }
  const $notification = {
    post(title, subtitle, body, options) {
      const url = typeof options === 'string' ? options : options?.url
      const message = { title: String(title ?? ''), subtitle: String(subtitle ?? ''), body: String(body ?? '') }
      if (url) message.action = { type: 'openUrl', url }
      ctx.notify(message)
    },
  }
  const send = (method, options, callback) => {
    const o = typeof options === 'string' ? { url: options } : options
    const init = { headers: o.headers || {} }
    // $httpClient 的超时是秒，ctx.http 是毫秒
    init.timeout = (Number(o.timeout) || Number(settings.Parser_http_timeout || 20) + 1) * 1000
    if (o.body != null) init.body = o.body
    if (o['auto-redirect'] === false) init.redirect = 'manual'
    ctx.http[method](o.url, init).then(async res => {
      const body = o['binary-mode'] ? new Uint8Array(await res.arrayBuffer()) : await res.text()
      return [{ status: res.status, statusCode: res.status, headers: plainHeaders(res.headers) }, body]
    }).then(([res, body]) => callback(null, res, body), error => callback(String(error?.message || error), null, null))
  }
  const $httpClient = Object.fromEntries(
    ['get', 'post', 'put', 'delete', 'head', 'options', 'patch'].map(m => [m, (options, callback) => send(m, options, callback)])
  )
  let $done
  const finished = new Promise(resolve => { $done = resolve })

/* __UPSTREAM__ */
  return toResponse(ctx, await finished)
}

export default async function (ctx) {
  const html = { 'Content-Type': 'text/html; charset=utf-8' }
  if (/^https?:\/\/script\.hub\/reload/.test(ctx.request.url)) {
    return ctx.respond({ status: 200, headers: html, body: '<meta charset="UTF-8"><h1>Egern 不支持从网页重载，请在 App 内更新模块</h1>' })
  }
  try {
    return await runUpstream(ctx)
  } catch (error) {
    console.log('[Script Hub] ' + (error?.stack || error))
    return ctx.respond({ status: 500, headers: { 'Content-Type': 'text/plain; charset=utf-8' }, body: 'Script Hub: ' + (error?.message || error) })
  }
}
