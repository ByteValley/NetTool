// 从 Script-Hub 上游生成 Surge / Loon / Egern 三个版本。
// 用法：node build.mjs <Script-Hub 源码目录>   （需要 eslint@8，用来找出上游未声明的变量）
// 任何一处补丁对不上上游代码都会直接报错退出，不会产出半成品。
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const { Linter } = createRequire(import.meta.url)('eslint')
const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '../../..')
const UP = process.argv[2]
if (!UP) throw new Error('缺少 Script-Hub 源码目录')

const UP_RAW = 'https://raw.githubusercontent.com/Script-Hub-Org/Script-Hub/main/'
const MY_RAW = 'https://raw.githubusercontent.com/ByteValley/NetTool/main/Scripts/Enhancement/ScriptHub/'
const NAMES = ['script-hub', 'Rewrite-Parser', 'rule-parser', 'script-converter']

const read = file => fs.readFileSync(path.join(UP, file), 'utf8')
const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}
function replaceOnce(text, from, to) {
  if (text.split(from).length !== 2) throw new Error(`上游代码已变化，补丁位置应当恰好出现一次：${from.slice(0, 80)}`)
  return text.replace(from, () => to)
}
const banner = name =>
  `// Script Hub · ${name}.js，由 ByteValley/NetTool 自动生成，请勿手动修改\n` +
  `// 上游：https://github.com/Script-Hub-Org/Script-Hub （GPL-3.0，@小白脸 @xream @keywos @ckyb）\n`

// ---------- 补丁：脚本转换也遵守「关闭通知」，判断规则与上游另外两个脚本一致 ----------
function patchConverter(source) {
  return replaceOnce(
    source,
    'async function notify(title, subt, desc, opts) {\n',
    `async function notify(title, subt, desc, opts) {
  const localsetNtf = ($.lodash_get(arg, 'Notify') || $.getval('ScriptHub通知') || '').trim()
  let noNtf = istrue(parseQueryString($request.url.split(/\\/_end_\\//)[1] || '').noNtf)
  if (/^开启(?:通知)?$/.test(localsetNtf)) noNtf = false
  else if (/^关闭(?:通知)?$/.test(localsetNtf)) noNtf = true
  if (noNtf) return $.log(title, subt, desc)
`
  )
}

// ---------- Egern 原生脚本是严格模式，上游有未声明就赋值的变量，需要补声明 ----------
const PROVIDED = new Set(
  ('$request $response $argument $environment $persistentStore $httpClient $notification $done $httpAPI ' +
    '$task $prefs $notify $loon $rocket $native egern console setTimeout clearTimeout module process require').split(' ')
)
function undeclared(source) {
  const messages = new Linter().verify(source, {
    parserOptions: { ecmaVersion: 2022 },
    env: { es2022: true },
    rules: { 'no-undef': 'error' },
  })
  const fatal = messages.find(m => m.fatal)
  if (fatal) throw new Error(`上游脚本解析失败：${fatal.message}`)
  return [...new Set(messages.map(m => m.message.match(/^'(.+)' is not defined/)?.[1]).filter(Boolean))]
    .filter(name => !PROVIDED.has(name))
    .sort()
}

const [shimHead, shimTail] = fs.readFileSync(path.join(HERE, 'egern-shim.js'), 'utf8').split('/* __UPSTREAM__ */\n')
if (!shimTail) throw new Error('egern-shim.js 缺少 __UPSTREAM__ 标记')

for (const name of NAMES) {
  const source = name === 'script-converter' ? patchConverter(read(`${name}.js`)) : read(`${name}.js`)
  if (name === 'script-converter') write(path.join(HERE, `${name}.js`), banner(name) + source)
  const extra = undeclared(source)
  write(
    path.join(HERE, 'Egern', `${name}.js`),
    banner(name) + shimHead + (extra.length ? `let ${extra.join(', ')} // 上游未声明的变量\n` : '') + source.trimEnd() + '\n' + shimTail
  )
}

// ---------- Surge ----------
let surge = read('modules/script-hub.surge.sgmodule')
surge = replaceOnce(surge, `${UP_RAW}script-converter.js, timeout=300`, `${MY_RAW}script-converter.js, timeout=300, argument=Notify={{{Notify}}}`)
surge = replaceOnce(surge, '#!category=工具\n', '#!category=功能拓展\n')
write(path.join(ROOT, 'Surge/Module/Extension/ScriptHub.module'), surge.trimEnd() + '\n')

// ---------- Loon ----------
let loon = read('modules/script-hub.loon.plugin')
loon = replaceOnce(loon, `${UP_RAW}script-converter.js`, `${MY_RAW}script-converter.js`)
loon = replaceOnce(loon, '#!tag=工具\n', '#!tag=功能拓展\n')
write(path.join(ROOT, 'Loon/Plugin/Extension/ScriptHub.lpx'), loon.trimEnd() + '\n')

// ---------- Egern：匹配规则取自上游，参数改用 env_schema ----------
const upstreamEgern = read('modules/script-hub.egern.yaml')
const icons = loon.match(/^#!select=插件随机图标合集,\s*(.+)$/m)?.[1].split(/\s*,\s*/)
if (!icons?.length) throw new Error('上游 Loon 插件里找不到图标合集列表')
const entries = [...upstreamEgern.matchAll(/- http_request:\n {4}name: '(.+)'\n {4}match: (.+)\n {4}script_url: (\S+)/g)].map(
  ([, name, match, url]) => ({ name, match, file: url.slice(UP_RAW.length) })
)
if (entries.length !== 4 || entries.some(e => !NAMES.includes(e.file.replace(/\.js$/, '')))) throw new Error('上游 Egern 模块结构已变化')

const q = JSON.stringify
const schema = [
  ['NOTIFY', '通知', '关闭通知：重写、规则集、脚本转换都不再弹通知，只写日志；跟随链接：由转换链接里的 noNtf 决定。', '开启通知', ['开启通知', '关闭通知', '跟随链接']],
  ['HTTP_TIMEOUT', '请求超时', '下载来源内容的超时时间，单位秒。', '20'],
  ['BODY_MAX', '响应体上限', '脚本转换处理 mock 时允许的最大响应体，单位 KB。', '600'],
  ['ICON_RANDOM', '随机插件图标', '转换为 Loon 插件时使用随机图标。', '启用', ['启用', '禁用']],
  ['ICON_REPLACE', '替换原始图标', '转换为 Loon 插件时替换原有图标。', '禁用', ['启用', '禁用']],
  ['ICON_SET', '图标合集', '随机图标使用的合集。', icons[0], icons],
]
const yaml = [
  "name: 'Script Hub: 重写 & 规则集转换'",
  'description: https://script.hub',
  "author: '@小白脸 @xream @keywos @ckyb'",
  'homepage: https://github.com/Script-Hub-Org/Script-Hub',
  `icon: ${UP_RAW}assets/icon-dark144x144.png`,
  'env_schema:',
  ...schema.flatMap(([key, name, description, value, options]) => [
    `  ${key}:`,
    `    name: ${name}`,
    `    description: ${q(description)}`,
    `    default_value: ${q(value)}`,
    ...(options ? ['    options:', ...options.map(o => `      - ${q(o)}`)] : []),
  ]),
  '',
  'scriptings:',
  ...entries.flatMap(e => [
    '  - http_request:',
    `      name: '${e.name}'`,
    `      match: ${e.match}`,
    `      script_url: ${MY_RAW}Egern/${e.file}`,
    '      timeout: 300',
    '      update_interval: 86400',
  ]),
  '',
  'mitm:',
  '  hostnames:',
  '    includes:',
  '      - script.hub',
  "      - '*.script.hub'",
]
write(path.join(ROOT, 'Egern/Module/Extension/ScriptHub.yaml'), yaml.join('\n') + '\n')
console.log('已生成 Surge / Loon / Egern 三个版本')
