// Host half of @beckchiang/dsh-skin-manager.
//
// The manager is deliberately client-only: what it controls (which skin owns the
// background layer, and which power mode is active) lives in the browser page, and
// a skin that predates the contract must keep working with this plugin absent.
// So this half only proves the bundle loads and gives the client bundle a name to
// hang off; it registers no routes, no services and touches no storage.
export const name = '@beckchiang/dsh-skin-manager';

export const inject = [];

export function apply(ctx) {
  try {
    ctx?.logger?.info?.('skin-manager loaded (client-only: settings.section → 皮肤)');
  } catch (_) {
    // 日志不可用不影响加载
  }
}
