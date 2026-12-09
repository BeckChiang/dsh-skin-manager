# Changelog

## 0.1.6（2026-12-09）

- 启用 / 停用 / 关闭并刷新 三个按钮改为类名样式，补齐深色模式配色（以前直接用品牌色 + 白字，深色下发灰不易读）。
## 0.1.5 (2026-12-09)

- 修「刷新后忘了启用的皮肤」：启动时不再因为海洋的独立模式开关键而为空谈；改为皮肤注册时补挂载 + 最多 5 秒轮询等待晚加载的皮肤。
- 只有独立模式皮肤真的已经挂上舞台（节点存在）时才让路；仅剩一个开关键不再阻止恢复。
- 修面板标题仍显示 0.1.4：版本号改为从常量 `PLUGIN_VERSION` 统一读取。

## 0.1.0 — 2026-12-09

首个版本，给 DSH 皮肤一个统一开关。

- 对外契约 `window.__DSHSkinHost`（`dsh-skin-host/1`）：模块求值即安装，不等 React、不等面板渲染；`dsh-skin-host-ready` 事件兜住加载顺序颠倒。
- 舞台单例 `#dsh-skin-stage`（`fixed; inset:0; z-index:0; pointer-events:none`）：切换皮肤只销毁旧句柄、复用舞台，不闪白帧。
- 互斥三条路：托管皮肤之间互斥；与独立模式皮肤（`ossEnabled` / `#__open-sea-skin__`）互斥并提示"关掉并刷新"；自身重载不重复注册。
- 省电档 `auto / full / balanced / low`：写 `localStorage['dsh.skin.mode']`、`<html data-dsh-skin-mode>`，调皮肤 `setMode()`，发 `dsh-skin-mode` 事件；`prefers-reduced-motion` 优先于档位。
- `auto` 判定：reduced-motion → balanced；移动 UA / `deviceMemory<=2` / `hardwareConcurrency<=2` → low；触屏且 mem<=4 或 cores<=4 → balanced；其余 full。
- 记住 `dsh.skin.active`；皮肤晚于管理器加载时在 `register()` 里补挂载。
- 设置面板挂 `settings.section`（id `skin-manager`，order 46，「皮肤」），样式只用 `--dsw-alias-*` token。
- Host 半边只打一行日志，无路由无服务；管理器卸掉后皮肤照常独立运行。
- `test/smoke.mjs`：零依赖最小 DOM/React 替身，4 场景 32 项断言，覆盖注册/挂载/切档/卸载、加载顺序颠倒、与独立皮肤共存、自动档判定。
