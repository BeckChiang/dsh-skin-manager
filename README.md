# @beckchiang/dsh-skin-manager

给 DSH 皮肤一个统一开关：**谁接管背景、用哪档省电**，都在设置里一次改完；皮肤本身不依赖本插件，卸了它皮肤照常独立运行。

- 设置 → **皮肤**（`settings.section`，id `skin-manager`，order 46，纯前端，无路由无服务）
- 对外契约 `window.__DSHSkinHost`（`dsh-skin-host/1`），详见 [docs/CONTRACT.md](docs/CONTRACT.md)

## 它能做什么

1. **互斥挂载**：同一时刻只有一套皮肤占着 `#dsh-skin-stage`（`fixed; inset:0; z-index:0; pointer-events:none`），不会再出现两套皮肤叠在一起。
2. **省电档**：`自动 / 完整 / 均衡 / 省电`，写 `localStorage['dsh.skin.mode']` 与 `<html data-dsh-skin-mode>`，并调皮肤的 `setMode()`；`prefers-reduced-motion` 优先。
3. **独立模式兼容**：没接契约的老皮肤（如海洋皮肤 2.1）在「独立模式皮肤」栏里用它的自有键开关，明确提示"会刷新页面"。
4. **记住选择**：`dsh.skin.active`，重启后仍是最上次那套；皮肤晚于管理器加载也能补挂载。

## 它不做什么

- 不画任何动画、不改主题配色、不替代皮肤自己的设置面板。
- 不接管皮肤的 iframe 内部、不做字体/图标替换。
- 不写 DSH 的配置与服务；数据结构只有两个 localStorage 键。

## 安装

```bash
# 本地目录（开发）
plugin_manager install_bundle <本目录>

# 市场（发布后）
plugin_manager install_bundle @beckchiang/dsh-skin-manager
```

安装后打开「设置 → 皮肤」。若同时装着海洋皮肤（独立模式），面板会提示二选一。

## 自检

```bash
node test/smoke.mjs   # 32 项：契约安装、注册/挂载/切档/卸载、加载顺序颠倒、与独立皮肤共存、自动档判定
```

冒烟用最小 `window/document/React` 替身跑，不需要浏览器。

## 设计取舍

- **不用 DSH 服务**：管理器只碰 `slots`（挂一个设置分区）。不 `inject` 任何运行时服务，所以 DSH 升级时不容易跟着坏。
- **宿主在模块求值时装上**：不等 React、不等面板渲染，把"皮肤先加载"的竞态压到最小；剩下的用 `dsh-skin-host-ready` 事件兜。
- **舞台常驻不重建**：皮肤切换只 `destroy()` 旧句柄，舞台本身复用，避免闪一帧空白。
- **失败可见**：`mount()`/`setMode()` 抛异常只写面板错误条，不冒泡到 DSH。

## 配套皮肤

- [`@beckchiang/dsh-energy-skin`](https://github.com/BeckChiang/dsh-energy-skin)：Google「能量」风格，三层光 + 1+1=3 交叠高光 + 像素鲸跃出，三档省电；装了本插件就会出现在「已接入的皮肤」里。
- 未适配的旧皮肤（如海洋皮肤）继续走「独立模式皮肤」栏：管理器只探测与开关，不改它的代码和视觉。

## License

MIT
