// 冒烟测试：模拟 Surge / Loon / Egern 环境，确认开关对三种转换都有效，且 Egern 版输出与上游一致。
// 用法：node test.mjs <Script-Hub 源码目录>
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const UP = process.argv[2]
const quiet = { log() {}, error() {}, warn() {}, info() {} }

// 含动态 enable 的 Loon 插件：转 Surge 时会触发「跨目标转换提示」
const PLUGIN = `#!name=Demo
#!desc=demo
[Argument]
sw=switch,true,false,tag=开关
[Rule]
DOMAIN,ad.example.com,REJECT
[Script]
http-response ^https:\\/\\/a\\.example\\.com script-path=https://x.example.com/a.js, requires-body=true, tag=demo, enable={sw}
[MITM]
hostname = a.example.com
`
const FILES = {
  'https://x.example.com/demo.plugin': PLUGIN,
  'https://x.example.com/a.list': 'DOMAIN,a.com\nDOMAIN-SUFFIX,b.com\nIP-CIDR,1.1.1.0/24\n',
  'https://x.example.com/a.js': '$done({body: "ok"})\n',
}
const S = 'https://script.hub/'
const E = '/_end_/'
const CASES = {
  rewrite: ['Rewrite-Parser', `${S}file/_start_/https://x.example.com/demo.plugin${E}demo.sgmodule?type=loon-plugin&target=surge-module`],
  rewriteFail: ['Rewrite-Parser', `${S}file/_start_/https://x.example.com/none${E}none.sgmodule?type=qx-rewrite&target=nope-module`],
  rule: ['rule-parser', `${S}file/_start_/https://x.example.com/a.list${E}a.list?type=rule-set&target=surge-rule-set`],
  ruleFail: ['rule-parser', `${S}file/_start_/https://x.example.com/none${E}none.list?type=rule-set&target=surge-rule-set`],
  convert: ['script-converter', `${S}convert/_start_/https://x.example.com/a.js${E}a.js?type=qx-script&target=surge-script`],
  convertFail: ['script-converter', `${S}convert/_start_/https://x.example.com/none${E}none.js?type=qx-script&target=surge-script`],
  page: ['script-hub', S],
}
const NOTIFIES = ['rewrite', 'rewriteFail', 'ruleFail', 'convertFail']

function runLegacy(file, url, { app, notify }) {
  return new Promise((resolve, reject) => {
    const notes = []
    const timer = setTimeout(() => reject(new Error('超时 ' + url)), 8000)
    const request = (o, cb) => setTimeout(() => (FILES[o.url] ? cb(null, { status: 200, headers: {} }, FILES[o.url]) : cb('下载失败')), 1)
    const box = {
      $request: { url, headers: {} },
      $persistentStore: { read: k => (app === 'Loon' && k === 'ScriptHub通知' ? notify : null), write: () => true },
      $httpClient: { get: request, post: request },
      $notification: { post: (...a) => notes.push(a) },
      $done: value => { clearTimeout(timer); setTimeout(() => resolve({ notes, body: value.response.body, status: value.response.status }), 5) },
      console: quiet, setTimeout, clearTimeout,
    }
    if (app === 'Surge') Object.assign(box, { $environment: { 'surge-version': '5' }, $argument: `Notify=${notify}` })
    else box.$loon = 'Loon'
    vm.runInNewContext(fs.readFileSync(file, 'utf8'), box)
  })
}

async function runEgern(name, url, env) {
  const notes = []
  const file = path.join(HERE, 'Egern', `${name}.js`)
  const mod = await import('data:text/javascript;base64,' + fs.readFileSync(file).toString('base64')).catch(() => import(pathToFileURL(file)))
  const get = async u => {
    if (!FILES[u]) throw new Error('下载失败')
    return new Response(FILES[u])
  }
  const saved = { ...console }
  Object.assign(console, quiet)
  try {
    const out = await mod.default({
      env, request: { url, method: 'GET', headers: new Headers({ 'User-Agent': 'Egern' }) },
      storage: { get: () => null, set() {} }, http: { get, post: get },
      notify: n => notes.push(n), respond: r => r,
    })
    return { notes, body: out.body, status: out.status }
  } finally { Object.assign(console, saved) }
}
const clean = text => String(text).replace(/转换时间.*/g, '').replace(/^#!(date|icon).*$/gm, '')

const local = n => (n === 'script-converter' ? path.join(HERE, `${n}.js`) : path.join(UP, `${n}.js`))
for (const [label, [name, url]] of Object.entries(CASES)) {
  const loud = NOTIFIES.includes(label)
  const status = /Fail$/.test(label) ? 500 : 200
  const results = {}
  for (const notify of ['开启通知', '关闭通知', '跟随链接']) {
    for (const suffix of ['', 'noNtf=true']) {
      const u = suffix && url.includes('?') ? `${url}&${suffix}` : url
      const expected = loud && (notify === '开启通知' || (notify === '跟随链接' && !suffix)) ? 1 : 0
      results.Surge = await runLegacy(local(name), u, { app: 'Surge', notify })
      results.Loon = await runLegacy(local(name), u, { app: 'Loon', notify })
      results.Egern = await runEgern(name, u, { NOTIFY: notify })
      for (const [app, r] of Object.entries(results)) {
        assert.equal(Math.min(r.notes.length, 1), expected, `${app} ${label} ${notify} ${suffix}: ${JSON.stringify(r.notes)}`)
        assert.equal(r.status, status, `${app} ${label} 状态码 ${r.status}: ${String(r.body).slice(0, 300)}`)
      }
      assert.equal(clean(results.Egern.body), clean(results.Surge.body), `Egern 与 Surge 输出不一致：${label}`)
      if (label === 'rewrite' && expected) assert.match(JSON.stringify(results.Egern.notes), /动态布尔值/)
    }
  }
}
// 默认值与空值：没填参数时照常通知
assert.equal((await runEgern(...CASES.ruleFail, {})).notes.length, 1)
console.log('全部通过')
