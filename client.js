// 客户端模块会被拼进同一个 bundle：整体包进 IIFE，避免顶层声明与其他插件重名。
(function () {
// Client half of @beckchiang/dsh-skin-manager.
//
// 目标：给「一套或多套皮肤」一个统一开关，同时保证皮肤本身**不依赖**本插件。
//
// 三层约定：
//   1. window.__DSHSkinHost —— 本文件在模块求值时就装上（不等 React、不等任何
//      皮肤先加载）。皮肤若发现它存在就 register() 一份适配器，把挂载/销毁/
//      省电档交给它；发现它不存在，就按自己的独立模式运行（现有海洋皮肤即如此）。
//      比本插件先加载的皮肤可以监听 `dsh-skin-host-ready` 事件再注册。
//   2. localStorage `dsh.skin.active` —— 当前托管的皮肤 id，重启后自动恢复。
//   3. localStorage `dsh.skin.mode` —— auto|full|balanced|low，省电档；同时写到
//      <html data-dsh-skin-mode>，纯 CSS 的皮肤也能读。
//
// 本文件任何一步失败都不能影响 DSH 本身：所有 DOM / storage / 皮肤回调都包了
// try/catch，异常只写进面板的 error 条。

const MODULE_ID = '@beckchiang/dsh-skin-manager'
const PLUGIN_VERSION = '0.1.7'
const HOST_VERSION = 1
const HOST_API = 'dsh-skin-host/1'
const ACTIVE_KEY = 'dsh.skin.active'
const MODE_KEY = 'dsh.skin.mode'
const LEGACY_KEY = 'ossEnabled'
const STAGE_ID = 'dsh-skin-stage'

const MODES = [
  { id: 'auto', label: '自动', hint: '按设备能力与系统「减少动态效果」判定' },
  { id: 'full', label: '完整', hint: '全部图层与动效，桌面独显推荐' },
  { id: 'balanced', label: '均衡', hint: '降帧、合并图层，笔记本可用' },
  { id: 'low', label: '省电', hint: '静态渐变，只在思考时动一下' },
]

const LEGACY_SKINS = [
  { id: 'open-sea-standalone', name: '海洋皮肤（独立模式）', pkg: 'open-sea-skin-dsh', key: LEGACY_KEY },
]

// ---- 存储（隐私模式下 localStorage 会抛，全部兜住） -------------------------
function lsGet(key) {
  try {
    return window.localStorage.getItem(key)
  } catch (_) {
    return null
  }
}
function lsSet(key, value) {
  try {
    window.localStorage.setItem(key, value)
    return true
  } catch (_) {
    return false
  }
}

// ---- 设备判定 ---------------------------------------------------------------
function prefersReduced() {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch (_) {
    return false
  }
}
function isCoarsePointer() {
  try {
    return window.matchMedia('(pointer: coarse)').matches
  } catch (_) {
    return false
  }
}
function isMobileUA() {
  const ua = (window.navigator && window.navigator.userAgent) || ''
  return /Android|iPhone|iPad|iPod|Mobile|HarmonyOS/i.test(ua)
}
// 只给「自动」一个初值；用户显式选过档位就永远以用户为准。
function detectMode() {
  try {
    if (prefersReduced()) return 'balanced'
    const nav = window.navigator || {}
    const mem = Number(nav.deviceMemory) || 8
    const cores = Number(nav.hardwareConcurrency) || 8
    if (isMobileUA() || mem <= 2 || cores <= 2) return 'low'
    if (isCoarsePointer() && (mem <= 4 || cores <= 4)) return 'balanced'
    return 'full'
  } catch (_) {
    return 'balanced'
  }
}
function storedMode() {
  const raw = lsGet(MODE_KEY)
  return MODES.some((m) => m.id === raw) ? raw : 'auto'
}
function effectiveMode() {
  const mode = storedMode()
  return mode === 'auto' ? detectMode() : mode
}
function labelOf(mode) {
  const found = MODES.find((m) => m.id === mode)
  return found ? found.label : mode
}
function legacyEnabled() {
  return lsGet(LEGACY_KEY) === 'true'
}

/** 独立模式皮肤是否真的已经自己挂上了（有舞台节点），而不是只留了个开关键。 */
function legacyRunning() {
  return LEGACY_SKINS.some((skin) => {
    try {
      return Boolean(document.getElementById('__open-sea-skin__'))
    } catch (_) {
      return false
    }
  })
}
function messageOf(err) {
  if (!err) return '未知错误'
  return String(err.message || err)
}

// ---- 舞台：所有托管皮肤都画在这一层 ----------------------------------------
// 与海洋皮肤的现行做法一致（fixed、inset 0、z-index 0、pointer-events none，
// 插到 body 首位），DSH 自己的界面永远在上层。
function stageElement() {
  let el = null
  try {
    el = document.getElementById(STAGE_ID)
  } catch (_) {
    el = null
  }
  if (el) return el
  const parent = document.body || document.documentElement
  if (!parent) return null
  el = document.createElement('div')
  el.id = STAGE_ID
  el.setAttribute('aria-hidden', 'true')
  el.style.cssText =
    'position:fixed;inset:0;z-index:0;overflow:hidden;pointer-events:none;contain:layout paint;'
  try {
    parent.insertBefore(el, parent.firstChild || null)
  } catch (_) {
    parent.appendChild(el)
  }
  return el
}

// ---- 运行时状态 -------------------------------------------------------------
const runtime = {
  // 共享注册表：客户端模块可能被求值两次（不同批次/副本），注册表放 window 上，
  // 让所有副本看到同一份皮肤列表，而不是各自持有一个空 Map。
  defs: (() => {
    try {
      if (!(window.__DSHSkinRegistry instanceof Map)) window.__DSHSkinRegistry = new Map()
      return window.__DSHSkinRegistry
    } catch (_) {
      return new Map()
    }
  })(),
  mounted: null, // 当前挂载返回的句柄
  activeId: null,
  error: '',
  listeners: new Set(),
}

function emit(kind, detail) {
  const payload = { kind, ...(detail || {}) }
  for (const fn of Array.from(runtime.listeners)) {
    try {
      fn(payload)
    } catch (_) {
      /* 面板自己的异常不能影响皮肤 */
    }
  }
  try {
    window.dispatchEvent(new CustomEvent('dsh-skin-host', { detail: payload }))
  } catch (_) {
    /* 老 WebView 没有 CustomEvent 就算了 */
  }
}

function setRootState(id, mode) {
  try {
    const root = document.documentElement
    if (!root) return
    if (id) root.setAttribute('data-dsh-skin', id)
    else root.removeAttribute('data-dsh-skin')
    root.setAttribute('data-dsh-skin-mode', mode || effectiveMode())
  } catch (_) {
    /* 无所谓 */
  }
}

// 舞台是「背景层」：DSH 默认在界面容器上画不透明底色，会把舞台整层盖住——
// 这就是「皮肤挂在 1920×1232 的舞台里、却什么也看不见」的原因。
// 有皮肤接管时把底色让成透明，卸载时原样还回去。只改 CSS 变量与一层极薄的
// 兜底样式，不动主题定义、不碰面板自身的层级。
/**
 * 舞台要能被看见，DSH 最外层的画布底色必须是透明的。这里只负责这一层：
 * 别名 token 交给皮肤自己上（它们知道该用多少透明度才既看得见又不糊字）。
 */
let backdropSaved = null

function applyBackdrop() {
  if (backdropSaved) return
  try {
    const root = document.documentElement
    backdropSaved = {}
    if (!document.getElementById('dsh-skin-backdrop')) {
      const style = document.createElement('style')
      style.id = 'dsh-skin-backdrop'
      style.textContent = 'html,body{background-color:transparent!important;}'
      ;(document.head || root).appendChild(style)
    }
  } catch (_) {
    backdropSaved = null
  }
}

function restoreBackdrop() {
  try {
    const style = document.getElementById('dsh-skin-backdrop')
    if (style && style.parentNode) style.parentNode.removeChild(style)
  } catch (_) {
    /* 已被外部清掉 */
  }
  if (!backdropSaved) return
  try {
    const root = document.documentElement
    for (const token of Object.keys(backdropSaved)) {
      const saved = backdropSaved[token]
      if (saved && saved.value) root.style.setProperty(token, saved.value, saved.priority)
      else root.style.removeProperty(token)
    }
  } catch (_) {
    /* 只读 root 的极端情况 */
  }
  backdropSaved = null
}

function unmount() {
  const stage = document.getElementById(STAGE_ID)
  if (stage) {
    try {
      stage.style.setProperty('z-index', '0')
    } catch (_) {
      /* 忽略 */
    }
  }
  const handle = runtime.mounted
  runtime.mounted = null
  runtime.activeId = null
  if (handle) {
    try {
      if (typeof handle.destroy === 'function') handle.destroy()
    } catch (err) {
      runtime.error = '卸载失败：' + messageOf(err)
    }
  }
  try {
    const el = document.getElementById(STAGE_ID)
    if (el) {
      el.innerHTML = ''
      if (el.parentNode) el.parentNode.removeChild(el)
    }
  } catch (_) {
    /* 舞台被外部删掉是正常的 */
  }
  restoreBackdrop()
  setRootState(null)
}

function applyModeToMounted(mode) {
  const handle = runtime.mounted
  if (!handle) return
  try {
    if (typeof handle.setMode === 'function') handle.setMode(mode)
  } catch (err) {
    runtime.error = '切换省电档失败：' + messageOf(err)
  }
}

function mount(id) {
  const def = runtime.defs.get(id)
  if (!def) {
    runtime.error = '没有找到皮肤 ' + id
    return false
  }
  unmount()
  const el = stageElement()
  if (!el) {
    runtime.error = '页面里找不到可挂载的容器'
    return false
  }
  const mode = effectiveMode()
  // 需要“叠在内容之上再挖洞”的皮肤（能量）声明 elevated：舞台升到内容层之上，
  // 面板/弹窗（z-index 6000+）仍在它上面。普通皮肤（海洋）保持 z-index 0。
  try {
    el.style.setProperty('z-index', def.elevated ? '50' : '0')
  } catch (_) {
    /* 忽略 */
  }
  try {
    const handle = def.mount(el, {
      mode,
      reducedMotion: prefersReduced(),
      mobile: isMobileUA(),
      coarsePointer: isCoarsePointer(),
      dpr: Number(window.devicePixelRatio) || 1,
    })
    runtime.mounted = handle && typeof handle === 'object' ? handle : null
    runtime.activeId = id
    runtime.error = ''
    applyBackdrop()
    applyModeToMounted(mode)
    setRootState(id, mode)
    return true
  } catch (err) {
    runtime.error = '挂载失败：' + messageOf(err)
    runtime.activeId = null
    setRootState(null)
    return false
  }
}

// ---- 对外契约 ---------------------------------------------------------------
function register(def) {
  if (!def || typeof def !== 'object') throw new Error('皮肤适配器必须是对象')
  if (typeof def.id !== 'string' || !def.id) throw new Error('皮肤适配器缺少 id')
  if (typeof def.mount !== 'function') throw new Error('皮肤 ' + def.id + ' 缺少 mount()')
  const id = def.id
  runtime.defs.set(id, { ...def, id, name: def.name || id, version: String(def.version || '') })
  emit('registered', { id, name: def.name || id })
  // 插件加载顺序不确定：皮肤可能比本插件晚加载。若它就是上次选中的那套，
  // 现在补挂载（但绝不抢独立模式的舞台）。
  if (id === (lsGet(ACTIVE_KEY) || '') && !runtime.activeId && !legacyRunning()) {
    mount(id)
    emit('active', { id })
  }
  return () => unregister(id)
}

function unregister(id) {
  if (!runtime.defs.has(id)) return
  if (runtime.activeId === id) {
    unmount()
    emit('active', { id: null })
  }
  runtime.defs.delete(id)
  emit('unregistered', { id })
}

// 切换皮肤时连 DSH 的深浅一起切：能量=深色，海洋=浅色。
// 首次接管时记住原值，全部停用后还回去。
let themeBefore = null

function syncTheme(id) {
  try {
    const body = document.body
    if (!body) return
    const dark = /energy/i.test(id) ? true : /open-sea|ocean/i.test(id) ? false : null
    if (dark === null) return
    if (themeBefore === null) themeBefore = body.hasAttribute('data-ds-dark-theme')
    if (dark) body.setAttribute('data-ds-dark-theme', '')
    else body.removeAttribute('data-ds-dark-theme')
    window.dispatchEvent(new Event('resize'))
  } catch (_) {
    /* 忽略 */
  }
}

function restoreTheme() {
  try {
    if (themeBefore === null) return
    const body = document.body
    if (!body) return
    if (themeBefore) body.setAttribute('data-ds-dark-theme', '')
    else body.removeAttribute('data-ds-dark-theme')
    window.dispatchEvent(new Event('resize'))
  } catch (_) {
    /* 忽略 */
  } finally {
    themeBefore = null
  }
}

function activate(id) {
  if (id === null || id === undefined || id === '') {
    unmount()
    restoreTheme()
    lsSet(ACTIVE_KEY, '')
    emit('active', { id: null })
    return true
  }
  if (!runtime.defs.has(id)) {
    runtime.error = '没有找到皮肤 ' + id
    emit('error', { message: runtime.error })
    return false
  }
  lsSet(ACTIVE_KEY, id)
  const ok = mount(id)
  if (ok) syncTheme(id)
  else restoreTheme()
  emit('active', { id: ok ? id : null })
  return ok
}

function setMode(next) {
  if (!MODES.some((m) => m.id === next)) return false
  lsSet(MODE_KEY, next)
  const mode = effectiveMode()
  applyModeToMounted(mode)
  setRootState(runtime.activeId, mode)
  try {
    window.dispatchEvent(new CustomEvent('dsh-skin-mode', { detail: { mode, choice: next } }))
  } catch (_) {
    /* 忽略 */
  }
  emit('mode', { mode, choice: next })
  return true
}

const host = {
  version: HOST_VERSION,
  api: HOST_API,
  register,
  unregister,
  activate,
  getSkins: () =>
    Array.from(runtime.defs.values()).map((d) => ({
      id: d.id,
      name: d.name,
      version: d.version,
      provider: d.provider || '',
      modes: (d.capabilities && d.capabilities.powerModes) || null,
    })),
  getActive: () => runtime.activeId,
  getMode: () => effectiveMode(),
  getModeChoice: () => storedMode(),
  setMode,
  onChange(fn) {
    if (typeof fn !== 'function') return () => {}
    runtime.listeners.add(fn)
    return () => runtime.listeners.delete(fn)
  },
}

// 已经有一个 host 就不要覆盖（模块被求值两次、或同时装了另一个管理器）：
// 本副本退化成门面，全部转调现存宿主。以前这里把 register/activate 换成空函数，
// 结果是「皮肤注册成功、宿主列表却是空的」——注册进了一个谁也看不见的副本。
if (window.__DSHSkinHost && window.__DSHSkinHost.api === HOST_API) {
  const existing = window.__DSHSkinHost
  host.register = (def) => existing.register(def)
  host.unregister = (id) => existing.unregister(id)
  host.activate = (id) => existing.activate(id)
  host.setMode = (mode) => existing.setMode(mode)
  host.getSkins = () => existing.getSkins()
  host.getActive = () => existing.getActive()
  host.getMode = () => existing.getMode()
  host.getModeChoice = () => existing.getModeChoice()
  host.onChange = (fn) => existing.onChange(fn)
} else {
  try {
    window.__DSHSkinHost = host
  } catch (_) {
    /* 只读 window 的极端情况 */
  }
}

// 同一页面里这个模块可能被求值多次（不同批次/副本）。此时 window 上的宿主才是
// 皮肤实际注册进去的那个；若对着本副本的闭包渲染，就会出现「已注册：（无）」
// 但皮肤自报 registered 的假象。所有读写都先走 window 上的宿主。
function liveHost() {
  const candidate = window.__DSHSkinHost
  return candidate && typeof candidate.getSkins === 'function' ? candidate : host
}

// 启动：把档位写进 <html>，在没有独立皮肤抢先时恢复上次选择。
function boot() {
  const mode = effectiveMode()
  setRootState(runtime.activeId, mode)
  emit('ready', { mode })
  const wanted = lsGet(ACTIVE_KEY) || ''
  if (!wanted || legacyRunning()) return
  // 皮肤模块可能晚于本模块求值：先试一次，再在注册事件里补挂。
  if (runtime.defs.has(wanted)) {
    activate(wanted)
    return
  }
  let tries = 0
  const timer = setInterval(() => {
    tries += 1
    if (runtime.defs.has(wanted)) {
      clearInterval(timer)
      if (!runtime.activeId) activate(wanted)
      return
    }
    if (tries >= 20) clearInterval(timer)
  }, 250)
}
// 只有真正持有 window 宿主的那个副本负责启动与恢复，否则两次求值会各挂一遍皮肤。
if (window.__DSHSkinHost === host) {
  try {
    boot()
  } catch (_) {
    /* 启动失败也不能拖垮 DSH */
  }
}

function legacyState() {
  // A legacy skin that also registered a hosted adapter is no longer "standalone":
  // it must appear once, in the hosted list. Match by package name / provider / id.
  const hostedNames = new Set()
  for (const def of runtime.defs.values()) {
    for (const value of [def.id, def.provider, def.package]) if (typeof value === 'string') hostedNames.add(value)
  }
  return LEGACY_SKINS.map((skin) => {
    let running = false
    try {
      running = skin.id === 'open-sea-standalone' ? Boolean(document.getElementById('__open-sea-skin__')) : false
    } catch (_) {
      running = false
    }
    const takenOver = hostedNames.has(skin.pkg)
    return {
      ...skin,
      takenOver,
      installed: running || lsGet(skin.key) !== null,
      running,
      enabled: lsGet(skin.key) === 'true',
    }
  }).filter((skin) => !skin.takenOver)
}

function snapshot() {
  return {
    skins: liveHost().getSkins(),
    activeId: liveHost().getActive() || runtime.activeId,
    storedActive: lsGet(ACTIVE_KEY) || '',
    choice: storedMode(),
    mode: effectiveMode(),
    detected: detectMode(),
    legacy: legacyState(),
    stage: (() => {
      try {
        const el = document.getElementById(STAGE_ID)
        if (!el) return '无舞台'
        return el.clientWidth + 'x' + el.clientHeight + '/' + el.children.length + '子'
      } catch (_) {
        return '读不到'
      }
    })(),
    error: runtime.error,
  }
}

const PANEL_CSS = `
#dsh-skin-root .dsp-btn{font:inherit;font-size:12px;line-height:1.5;padding:4px 10px;border-radius:8px;
  border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);
  color:var(--dsw-alias-label-primary);cursor:pointer;transition:background-color .15s ease,border-color .15s ease}
#dsh-skin-root .dsp-btn:hover{background:var(--dsw-alias-bg-layer-3,var(--dsw-alias-bg-layer-2))}
#dsh-skin-root .dsp-btn.primary{background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-bg-base)}
#dsh-skin-root .dsp-btn.primary:hover{filter:brightness(1.08)}
body[data-ds-dark-theme] #dsh-skin-root .dsp-btn{background:#262b36;border-color:#3b4354;color:#e9eef7}
body[data-ds-dark-theme] #dsh-skin-root .dsp-btn:hover{background:#2f3644}
body[data-ds-dark-theme] #dsh-skin-root .dsp-btn.primary{background:#3f6bf0;border-color:#3f6bf0;color:#fff}
body[data-ds-dark-theme] #dsh-skin-root .dsp-btn.primary:hover{background:#5078f5}
`

function ensurePanelCss() {
  try {
    if (document.getElementById('dsh-skin-ui')) return
    const style = document.createElement('style')
    style.id = 'dsh-skin-ui'
    style.textContent = PANEL_CSS
    ;(document.head || document.documentElement).appendChild(style)
  } catch (_) {
    /* 忽略 */
  }
}

const S = {
  card: {
    border: '1px solid var(--dsw-alias-border-l2)',
    borderRadius: 10,
    padding: '12px 14px',
    marginBottom: 12,
    background: 'var(--dsw-alias-bg-layer-1)',
  },
  title: { fontSize: 13, fontWeight: 600, marginBottom: 8 },
  note: { fontSize: 12, lineHeight: 1.6, color: 'var(--dsw-alias-label-secondary)' },
  row: { display: 'flex', alignItems: 'center', gap: 10, padding: '6px 0' },
  grow: { flex: 1, minWidth: 0 },
  name: { fontSize: 13 },
  sub: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)', marginTop: 2 },
  badge: {
    fontSize: 11,
    padding: '0 6px',
    marginLeft: 6,
    borderRadius: 6,
    border: '1px solid var(--dsw-alias-border-l2)',
    color: 'var(--dsw-alias-label-secondary)',
    whiteSpace: 'nowrap',
  },
  button: {
    fontSize: 12,
    padding: '4px 10px',
    borderRadius: 8,
    border: '1px solid var(--dsw-alias-border-l1)',
    background: 'transparent',
    color: 'var(--dsw-alias-label-primary)',
    cursor: 'pointer',
  },
  buttonPrimary: {
    fontSize: 12,
    padding: '4px 12px',
    borderRadius: 8,
    border: '1px solid var(--dsw-alias-brand-primary)',
    background: 'var(--dsw-alias-brand-primary)',
    color: '#fff',
    cursor: 'pointer',
  },
  optionRow: { display: 'flex', alignItems: 'flex-start', gap: 8, padding: '5px 0', cursor: 'pointer' },
  radio: { marginTop: 2 },
  error: {
    border: '1px solid var(--dsw-alias-state-error-primary)',
    borderRadius: 8,
    padding: '8px 10px',
    marginBottom: 12,
    fontSize: 12,
    color: 'var(--dsw-alias-state-error-primary)',
  },
}

window.__ModuleLoader__.load({
  id: MODULE_ID,
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useState } = React

    function Badge({ children }) {
      return h('span', { style: S.badge }, children)
    }

    function SkinManagerPanel() {
      const [view, setView] = useState(snapshot)

      useEffect(() => liveHost().onChange(() => setView(snapshot())), [])

      const refresh = useCallback(() => setView(snapshot()), [])

      const choose = useCallback(
        (id) => {
          liveHost().activate(id)
          refresh()
        },
        [refresh],
      )

      const pickMode = useCallback(
        (mode) => {
          liveHost().setMode(mode)
          refresh()
        },
        [refresh],
      )

      const toggleLegacy = useCallback(
        (skin) => {
          // 独立模式皮肤只认自己的键，且必须刷新页面才会重新挂载——所以按钮上
          // 明写「会刷新」，不做无提示的重载。
          lsSet(skin.key, skin.enabled ? 'false' : 'true')
          try {
            window.location.reload()
          } catch (_) {
            refresh()
          }
        },
        [refresh],
      )

      const skins = view.skins
      const activeSkin = skins.find((s) => s.id === view.activeId)

      const header = h(
        'div',
        { style: { marginBottom: 14 } },
        h('div', { style: { fontSize: 15, fontWeight: 600 } }, '皮肤'),
        h('div', { style: S.sub }, '统一开关。皮肤可以脱离本插件独立运行，接入后由这里托管挂载与省电档。v' + PLUGIN_VERSION),
      )

      const current = h(
        'div',
        { style: S.card },
        h('div', { style: S.title }, '当前皮肤'),
        h(
          'div',
          { style: S.row },
          h(
            'div',
            { style: S.grow },
            h('div', { style: S.name }, activeSkin ? activeSkin.name : '未启用'),
            h(
              'div',
              { style: S.sub },
              activeSkin
                ? [activeSkin.provider || activeSkin.id, activeSkin.version].filter(Boolean).join(' · ')
                : '没有任何皮肤接管背景，界面保持原生外观',
            ),
          ),
          activeSkin ? h('button', { className: 'dsp-btn', type: 'button', onClick: () => choose(null) }, '停用') : null,
        ),
      )

      const hosted = h(
        'div',
        { style: S.card },
        h('div', { style: S.title }, '已接入的皮肤'),
        skins.length === 0
          ? h(
              'div',
              { style: S.note },
              '还没有皮肤注册到 __DSHSkinHost。海洋皮肤 2.2 起会自动出现在这里；在此之前它仍按独立模式运行，见下方「独立模式皮肤」。',
            )
          : skins.map((skin) =>
              h(
                'div',
                { style: S.row, key: skin.id },
                h(
                  'div',
                  { style: S.grow },
                  h(
                    'div',
                    { style: S.name },
                    skin.name,
                    skin.id === view.activeId ? h(Badge, null, '运行中') : null,
                  ),
                  h(
                    'div',
                    { style: S.sub },
                    [skin.provider || skin.id, skin.version, skin.modes ? '支持省电档' : '不支持分档']
                      .filter(Boolean)
                      .join(' · '),
                  ),
                ),
                skin.id === view.activeId
                  ? h('button', { className: 'dsp-btn', type: 'button', onClick: () => choose(null) }, '停用')
                  : h('button', { className: 'dsp-btn primary', type: 'button', onClick: () => choose(skin.id) }, '启用'),
              ),
            ),
      )

      const diagnostics = h(
        'div',
        { style: S.card },
        h('div', { style: S.title }, '诊断'),
        h(
          'div',
          { style: S.note },
          [
            '已注册：' + (skins.length ? skins.map((s) => `${s.id}(${s.version || '?'})`).join('、') : '（无）'),
            '能量模块全局：' + (window.__energySkin ? '存在' : '不存在'),
            '能量自报状态：' + (window.__energySkinStatus || '未上报'),
            '海洋独立开关键：' + String(lsGet(LEGACY_KEY)),
            '舞台：' + view.stage,
            '挂载记录：' + (window.__energySkinMounted ? JSON.stringify(window.__energySkinMounted) : '无'),
            '最近错误：' + (view.error || '无'),
          ].join('　|　'),
        ),
      )

      const modes = h(
        'div',
        { style: S.card },
        h('div', { style: S.title }, '省电档'),
        MODES.map((mode) =>
          h(
            'label',
            { style: S.optionRow, key: mode.id },
            h('input', {
              type: 'radio',
              name: 'dsh-skin-mode',
              style: S.radio,
              checked: view.choice === mode.id,
              onChange: () => pickMode(mode.id),
            }),
            h(
              'div',
              { style: S.grow },
              h('div', { style: S.name }, mode.label),
              h(
                'div',
                { style: S.sub },
                mode.id === 'auto' ? mode.hint + '（当前判定：' + labelOf(view.detected) + '）' : mode.hint,
              ),
            ),
          ),
        ),
        h(
          'div',
          { style: { ...S.note, marginTop: 8 } },
          '当前生效：' +
            labelOf(view.mode) +
            '。档位写进 localStorage 的 dsh.skin.mode，并同步到 <html data-dsh-skin-mode>；不接这些约定的皮肤会忽略它。',
        ),
      )

      const legacy = view.legacy.length
        ? h(
            'div',
            { style: S.card },
            h('div', { style: S.title }, '独立模式皮肤（不依赖本插件）'),
            view.legacy.map((skin) =>
              h(
                'div',
                { style: S.row, key: skin.id },
                h(
                  'div',
                  { style: S.grow },
                  h('div', { style: S.name }, skin.name),
                  h(
                    'div',
                    { style: S.sub },
                    skin.running
                      ? '正在运行；与托管皮肤同时开启会重叠，请二选一'
                      : skin.installed
                        ? '已安装，当前关闭'
                        : '未检测到（装了才显示开关）',
                  ),
                ),
                skin.installed
                  ? h(
                      'button',
                      { className: 'dsp-btn', type: 'button', onClick: () => toggleLegacy(skin) },
                      skin.enabled ? '关闭并刷新' : '开启并刷新',
                    )
                  : null,
              ),
            ),
            h(
              'div',
              { style: { ...S.note, marginTop: 8 } },
              '这类皮肤自己挂载舞台，只能用它自己的键开关，改完必须刷新页面。等它接入 __DSHSkinHost 之后这一栏会自动消失。',
            ),
          )
        : null

      const errorBar = view.error
        ? h(
            'div',
            { style: S.error },
            view.error,
            ' ',
            h(
              'button',
              { className: 'dsp-btn', type: 'button', onClick: refresh },
              '知道了',
            ),
          )
        : null

      ensurePanelCss()

      return h(
        'div',
        { id: 'dsh-skin-root', style: { maxWidth: 560, padding: '4px 2px 24px' } },
        header,
        errorBar,
        current,
        hosted,
        diagnostics,
        modes,
        legacy,
        h(
          'div',
          { style: S.note },
          '判断依据：skin-manager 只负责「谁来画背景」和「省电档」，不托管皮肤内部的动画、不做主题配色。皮肤自己的设置面板仍在它自己那里。',
        ),
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        // 比本插件先加载的皮肤靠在 `dsh-skin-host-ready` 上再注册；这里补一次
        // 广播，且每次都重发（DSH 热重载会重新 apply）。
        try {
          window.dispatchEvent(new CustomEvent('dsh-skin-host-ready'))
        } catch (_) {
          /* 忽略 */
        }
        ctx.slots.inject('settings.section', () =>
          ctx.slots.register(
            {
              name: 'settings.section',
              id: 'skin-manager',
              order: 46,
              label: '皮肤',
            },
            SkinManagerPanel,
          ),
        )
      },
    }
  },
})
})()
