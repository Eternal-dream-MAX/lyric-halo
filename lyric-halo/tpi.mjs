const sdk = globalThis.__tianshuTPI;
if (!sdk || typeof sdk.defineTianshuPlugin !== 'function') {
  throw new Error('TPI host SDK is unavailable. Load this plugin from Tianshu or the local test host.');
}

export const TPI_BRAND = Symbol.for('tianshu.tpi.plugin/v1');
export const tpiVersion = typeof sdk.version === 'string' ? sdk.version : '3.0';
export const { defineTianshuPlugin } = sdk;
export const defineTianshuPluginV3 = defineTianshuPlugin;

export function defineProvider(handler) {
  return typeof handler === 'function' ? { invoke: handler } : handler;
}

export function defineWorkflowNode(handler) {
  return typeof handler === 'function' ? { execute: handler } : handler;
}

export function defineCustomEditor(handler) {
  return typeof handler === 'function' ? { dispatch: handler } : handler;
}
