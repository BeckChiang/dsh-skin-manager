# 皮肤适配器契约（dsh-skin-host/1）

面向「想被 skin-manager 托管」的皮肤作者。**一句话**：`window.__DSHSkinHost` 存在就注册适配器，不存在就用你自己的独立模式跑——皮肤永远不因为缺这个插件而不可用。

- 宿主：`@beckchiang/dsh-skin-manager`（设置 → 皮肤）
- 契约版本：`api: 'dsh-skin-host/1'`，`version: 1`
- 破坏性改动会换 api 字符串（`dsh-skin-host/2`），只加字段不换。

## 1. 发现与注册

skin-manager 在**模块求值时**就装上 `window.__DSHSkinHost`（不等 React、不等设置面板渲染）。但客户端模块加载顺序不保证，所以皮肤要写两条路：

```js
export function apply() {} // 皮肤自己的 client 插件

function attach() {
  const host = window.__DSHSkinHost
  if (!host || host.api !== 'dsh-skin-host/1') return false
  // 已经被托管过就不要重复注册（热重载会再跑一遍）
  if (host.getSkins().some((s) => s.id === SKIN_ID)) return true
  host.register(adapter)
  return true
}

// 1) 宿主已经在 → 直接注册
if (!attach()) {
  // 2) 宿主还没到 → 等它广播 ready 再注册；超时（比如没装管理器）就走独立模式
  window.addEventListener('dsh-skin-host-ready', attach, { once: true })
  standaloneMount() // 先按独立模式跑，宿主出现时再让位（见 §6）
}
```

`dsh-skin-host-ready` 由管理器在 `apply()` 里广播，热重载时会重发，可以放心重复监听。

## 2. 适配器对象

```js
const adapter = {
  id: 'open-sea',                    // 必填，全局唯一，也是 localStorage 里记的值
  name: '海洋',                      // 面板显示名
  version: '2.2.0',
  provider: 'open-sea-skin-dsh',     // 包名，便于排查
  capabilities: { powerModes: ['full', 'balanced', 'low'] },
  mount(stage, ctx) {                // 必填，同步返回句柄
    // stage: 宿主提供的舞台元素（见 §3）
    // ctx:   { mode, reducedMotion, mobile, coarsePointer, dpr }
    return {
      destroy() {},                  // 必填，移除 DOM/解绑事件/停 rAF/释放纹理
      setMode(mode) {},              // 可选，宿主切省电档时调用
    }
  },
}
```

`mount()` 抛异常不会白屏：管理器捕获后写进面板错误条，可以重试。

## 3. 舞台

```html
<div id="dsh-skin-stage"
     style="position:fixed;inset:0;z-index:0;overflow:hidden;pointer-events:none;
            contain:layout paint;">
```

- 插在 `<body>` 首位，`z-index:0`，**`pointer-events:none`**：皮肤永远不能挡 DSH 的交互。
- 宿主保证同一时刻只有一个舞台、一套皮肤。你不需要自己 `insertBefore`，也不要 `position:fixed` 再造一层全屏节点——**画在 stage 里面**。
- 可以往里放 `<canvas>`、`<iframe>`、`<svg>`；用 `width:100%;height:100%` 铺满。
- `destroy()` 之后 stage 会被清空并移除，你不必负责删它。

## 4. 省电档

| 值 | 语义 | 期望实现 |
|---|---|---|
| `full` | 桌面独显 | 60fps rAF、全图层、全粒子 |
| `balanced` | 笔记本/触屏 | ≤30fps、合并图层、关掉最贵的模糊 |
| `low` | 手机/Linux 低配 | 静态渐变 + 事件驱动（仅在思考/滚动时动一下），不常驻 rAF |

- 宿主按 `localStorage['dsh.skin.mode']`（`auto|full|balanced|low`）决定，`auto` 时用设备能力与 `prefers-reduced-motion` 判定。
- 生效值同时写在 `<html data-dsh-skin-mode="...">`，纯 CSS 皮肤可以直接：

```css
html[data-dsh-skin-mode='low'] .aurora { animation: none; opacity: .35 }
```

- 切档时会调用 `handle.setMode(mode)`，也会 `dispatchEvent(new CustomEvent('dsh-skin-mode', { detail: { mode, choice } }))`。
- `ctx.reducedMotion === true` 时**必须**关掉持续动画（系统无障碍设置优先于档位）。

## 5. 宿主 API

```ts
window.__DSHSkinHost = {
  version: 1,
  api: 'dsh-skin-host/1',
  register(def): () => void        // 返回 dispose
  unregister(id): void
  activate(id | null): boolean     // null = 停用（回到原生外观）
  getSkins(): Array<{ id, name, version, provider, modes }>
  getActive(): string | null
  getMode(): 'full' | 'balanced' | 'low'
  getModeChoice(): 'auto' | 'full' | 'balanced' | 'low'
  setMode(mode): boolean
  onChange(fn): () => void         // fn({ kind, ... })，kind = ready|registered|unregistered|active|mode|error
}
```

`window` 事件：`dsh-skin-host`（同上 `kind`，`detail` 里带载荷）、`dsh-skin-host-ready`、`dsh-skin-mode`。

存储键（皮肤可读不可指望写生效）：

| 键 | 值 | 写入方 |
|---|---|---|
| `dsh.skin.active` | 托管皮肤的 id，空串=停用 | 管理器 |
| `dsh.skin.mode` | `auto`/`full`/`balanced`/`low` | 管理器（面板） |
| `ossEnabled` | 独立模式海洋皮肤的开关（历史键） | 海洋皮肤 / 面板的兼容开关 |

## 6. 独立运行（硬要求）

皮肤必须满足：**没装 skin-manager 也是完整功能**。

- 独立模式自己挂舞台、自己读自己的设置键（海洋皮肤：`ossEnabled` + 自带面板）。
- 托管模式把挂载、销毁、切档交给宿主，**不再**自己 `insertBefore` 一层全屏舞台。
- 两者切换不允许同时存在：发现 host 时若已独立挂载，先 `standaloneUnmount()` 再 `host.register()`；不要保留两套舞台。
- 独立模式的设置（画质档、面板展开状态）在托管模式下仍读同一份存储，避免"切过去设置丢了"。

## 7. 不要做的事

- 不要改 DSH 的 DOM 结构（挪 `#root`、给 `body` 加 `transform`/`filter`——会破坏 `position:fixed` 与毛玻璃）。
- 不要注入无前缀的全局样式；`id` 全部加自己前缀（如 `__open-sea-skin-glass__`），并在 `destroy()` 里删掉。
- 不要假设宿主服务（`slots`、`sessions`、`theme`）在托管模式下可用——托管模式只给你 `stage` 和 `ctx`；需要 DSH 数据的部分留在你自己的 client 插件里。
- 不要在 `mount()` 里做超过 ~16ms 的同步工作（首帧卡顿会被当成"皮肤很卡"）。
- 不要轮询 `__DSHSkinHost`：用事件 + 一次性重试。

## 8. 兼容性

| 皮肤版本 | 行为 |
|---|---|
| `open-sea-skin-dsh < 2.2` | 无适配器；管理器的「独立模式皮肤」栏可开/关（需刷新） |
| `open-sea-skin-dsh >= 2.2` | 自动注册，出现在「已接入的皮肤」 |
| 没有 skin-manager | 皮肤按 §6 独立运行 |
