// skin-manager 冒烟：不开浏览器，用最小 window/document/React 替身验证
//   1) __DSHSkinHost 契约装得上、版本对得上
//   2) register → activate → setMode → 停用 的整条链路
//   3) 插件加载顺序颠倒（皮肤晚于管理器）也能补挂载
//   4) 独立模式皮肤开着时，管理器不去抢舞台
// 用法：node test/smoke.mjs（node 20+，零依赖）
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, resolve } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const CLIENT = resolve(here, '../client.js')

let failed = 0
function check(name, ok, extra) {
  if (ok) console.log(`  ok   ${name}`)
  else {
    failed++
    console.log(`  FAIL ${name}${extra ? ` — ${extra}` : ''}`)
  }
}

// ---- 最小 DOM ---------------------------------------------------------------
function makeNode(tag) {
  const node = {
    tagName: tag,
    parentNode: null,
    firstChild: null,
    children: [],
    _attrs: {},
    _html: '',
    style: { cssText: '' },
    setAttribute(k, v) {
      this._attrs[k] = String(v)
    },
    removeAttribute(k) {
      delete this._attrs[k]
    },
    getAttribute(k) {
      return k in this._attrs ? this._attrs[k] : null
    },
    appendChild(child) {
      child.parentNode = this
      this.children.push(child)
      if (!this.firstChild) this.firstChild = child
      return child
    },
    insertBefore(child, ref) {
      child.parentNode = this
      this.children.unshift(child)
      this.firstChild = child
      if (ref === null || ref === undefined) return child
      return child
    },
    removeChild(child) {
      this.children = this.children.filter((c) => c !== child)
      this.firstChild = this.children[0] || null
      child.parentNode = null
      return child
    },
  }
  Object.defineProperty(node, 'innerHTML', {
    get() {
      return this._html
    },
    set(v) {
      this._html = String(v)
      if (v === '') {
        this.children = []
        this.firstChild = null
      }
    },
  })
  return node
}

function makeDom() {
  const byId = new Map()
  // 真 DOM 里移除节点后 getElementById 就查不到了，替身也得这样。
  function bind(node) {
    const removeChild = node.removeChild.bind(node)
    node.removeChild = (child) => {
      const out = removeChild(child)
      if (child && child._id) byId.delete(child._id)
      return out
    }
    return node
  }
  const doc = {
    documentElement: bind(makeNode('html')),
    body: bind(makeNode('body')),
    createElement(tag) {
      const node = bind(makeNode(tag))
      Object.defineProperty(node, 'id', {
        get() {
          return node._id || ''
        },
        set(v) {
          node._id = String(v)
          byId.set(node._id, node)
        },
      })
      return node
    },
    getElementById(id) {
      return byId.get(id) || null
    },
  }
  return doc
}

function makeWindow({ store = {}, ua = 'Mozilla/5.0 (Windows NT 10.0)', reduce = false, cores = 16 } = {}) {
  const data = new Map(Object.entries(store))
  const doc = makeDom()
  const dispatched = []
  const listeners = new Map()
  const win = {
    localStorage: {
      getItem: (k) => (data.has(k) ? data.get(k) : null),
      setItem: (k, v) => data.set(k, String(v)),
      removeItem: (k) => data.delete(k),
    },
    navigator: { userAgent: ua, hardwareConcurrency: cores, deviceMemory: 8 },
    devicePixelRatio: 2,
    matchMedia: (q) => ({
      matches: q.includes('prefers-reduced-motion') ? reduce : q.includes('pointer: coarse'),
    }),
    dispatchEvent: (ev) => {
      dispatched.push(ev)
      return true
    },
    addEventListener: (type, fn) => listeners.set(type, fn),
    removeEventListener: () => {},
    location: { reload: () => {} },
    setTimeout: (fn) => {
      fn()
      return 0
    },
    clearTimeout: () => {},
  }
  win.document = doc
  win.window = win
  return { win, doc, dispatched }
}

// 最小 React：只用 createElement，事件 props 原样保留（不渲染，不跑 hook）。
const React = {
  createElement: (tag, props, ...kids) => ({ tag, props: props || {}, kids }),
  useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
  useEffect: () => {},
  useCallback: (fn) => fn,
  useMemo: (fn) => fn(),
  useRef: (init) => ({ current: init }),
}

function installGlobals({ win, doc }) {
  globalThis.window = win
  globalThis.document = doc
  globalThis.CustomEvent = class CustomEvent {
    constructor(type, init) {
      this.type = type
      this.detail = (init && init.detail) || {}
    }
  }
  globalThis.__ModuleLoader__ = {
    load: (mod) => {
      globalThis.__mod = mod
    },
  }
  // client.js 是通过 window.__ModuleLoader__ 注册的，替身两处都要挂。
  win.__ModuleLoader__ = globalThis.__ModuleLoader__
}

function requireStub(name) {
  if (name === 'react') return React
  if (name === 'react-dom') return { createPortal: (el) => el }
  throw new Error('unexpected require: ' + name)
}

// 皮肤适配器：记录调用，供断言
function fakeSkin(id, log) {
  return {
    id,
    name: '测试皮肤',
    version: '9.9.9',
    provider: 'test-provider',
    capabilities: { powerModes: ['full', 'balanced', 'low'] },
    mount(stage, ctx) {
      log.push(['mount', id, ctx.mode, Boolean(stage)])
      return {
        destroy() {
          log.push(['destroy', id])
        },
        setMode(mode) {
          log.push(['setMode', id, mode])
        },
      }
    },
  }
}

async function load(opts) {
  const env = makeWindow(opts)
  installGlobals(env)
  globalThis.__mod = null
  const url = pathToFileURL(CLIENT).href + '?v=' + Math.random().toString(36).slice(2)
  await import(url)
  const mod = globalThis.__mod
  // 模块 body 里 require 由 factory 参数注入，这里补上（ModuleLoader 正常会传）。
  return { ...env, mod, host: env.win.__DSHSkinHost, getMod: () => mod }
}

// ---- 场景 1：基本链路 -------------------------------------------------------
{
  console.log('场景 1 · 契约与开关链路')
  const { win, doc, mod, host, dispatched } = await load()
  check('模块 id 正确', mod.id === '@beckchiang/dsh-skin-manager', mod.id)
  check('host 已安装', Boolean(host), 'window.__DSHSkinHost 为空')
  check('host api 版本', host && host.api === 'dsh-skin-host/1', host && host.api)

  // 模块没有 factory 调用时 mod.factory 是函数，这里手动喂 require
  const inner = mod.factory(requireStub)
  check('返回 plugins 定义', typeof inner.apply === 'function')
  let meta = null
  let comp = null
  const slots = {
    inject: (_name, fn) => fn(),
    register: (m, c) => {
      meta = m
      comp = c
      return () => {}
    },
  }
  inner.apply({ slots })
  check('挂到 settings.section', meta && meta.name === 'settings.section' && meta.id === 'skin-manager')
  check('面板是组件', typeof comp === 'function')

  const log = []
  const dispose = host.register(fakeSkin('ocean', log))
  check('注册后出现在列表', host.getSkins().length === 1 && host.getSkins()[0].id === 'ocean')

  const ok = host.activate('ocean')
  const stage = doc.getElementById('dsh-skin-stage')
  check('启用成功', ok === true)
  check('建了舞台并插到 body 首位', Boolean(stage) && doc.body.firstChild === stage)
  check('舞台不挡交互', /pointer-events:none/.test(stage.style.cssText), stage.style.cssText)
  check('mount 拿到模式与舞台', log[0] && log[0][0] === 'mount' && log[0][3] === true, JSON.stringify(log[0]))
  check('html 打了皮肤标记', doc.documentElement.getAttribute('data-dsh-skin') === 'ocean')
  check('记住了选择', win.localStorage.getItem('dsh.skin.active') === 'ocean')

  host.setMode('low')
  check('切档写进 storage', win.localStorage.getItem('dsh.skin.mode') === 'low')
  check('切档同步到 html', doc.documentElement.getAttribute('data-dsh-skin-mode') === 'low')
  check('切档通知皮肤', log.some((e) => e[0] === 'setMode' && e[2] === 'low'))

  host.activate(null)
  check('停用后销毁', log.some((e) => e[0] === 'destroy'))
  check('停用后舞台移除', doc.getElementById('dsh-skin-stage') === null)
  check('停用后清掉标记', doc.documentElement.getAttribute('data-dsh-skin') === null)

  dispose()
  check('dispose 后列表清空', host.getSkins().length === 0)
  check('ready 事件已发出', dispatched.some((ev) => ev.type === 'dsh-skin-host' && ev.detail.kind === 'ready'))
}

// ---- 场景 2：皮肤晚加载（顺序颠倒）+ 恢复上次选择 ---------------------------
{
  console.log('场景 2 · 皮肤晚于管理器加载')
  const { host, mod } = await load({ store: { 'dsh.skin.active': 'ocean' } })
  mod.factory(requireStub).apply({ slots: { inject: (_n, fn) => fn(), register: () => () => {} } })
  check('启动时没有皮肤', host.getSkins().length === 0)
  const log = []
  host.register(fakeSkin('ocean', log))
  check('后注册的皮肤被自动补挂载', log.length > 0 && log[0][0] === 'mount', JSON.stringify(log))
  check('补挂载后 active 正确', host.getActive() === 'ocean')
}

// ---- 场景 3：独立模式皮肤开着时不抢舞台 ------------------------------------
{
  console.log('场景 3 · 与独立模式皮肤共存')
  const { host, doc, mod } = await load({ store: { 'dsh.skin.active': 'ocean', ossEnabled: 'true' } })
  // 真实现里海洋 2.2 起在有宿主时不再自挂；这里用它的舞台节点代表「已经自己挂上了」。
  const legacyStage = doc.createElement('div')
  legacyStage.id = '__open-sea-skin__'
  doc.body.appendChild(legacyStage)
  mod.factory(requireStub).apply({ slots: { inject: (_n, fn) => fn(), register: () => () => {} } })
  const log = []
  host.register(fakeSkin('ocean', log))
  check('独立皮肤开着时不自作主张挂载', log.length === 0, JSON.stringify(log))
  check('没有建舞台', doc.getElementById('dsh-skin-stage') === null)
  // 手动启用仍然允许（用户明确点了按钮）
  host.activate('ocean')
  check('手动启用可用', host.getActive() === 'ocean')
}

// ---- 场景 4：自动档判定 -----------------------------------------------------
{
  console.log('场景 4 · 省电档自动判定')
  const desktop = await load()
  check('桌面默认完整档', desktop.host.getMode() === 'full', desktop.host.getMode())

  const phone = await load({ ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile', cores: 4 })
  check('移动端默认省电档', phone.host.getMode() === 'low', phone.host.getMode())

  const quiet = await load({ reduce: true })
  check('减少动态效果 → 均衡档', quiet.host.getMode() === 'balanced', quiet.host.getMode())
}

console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项失败`)
process.exit(failed === 0 ? 0 : 1)
