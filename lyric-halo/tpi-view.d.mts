/**
 * Browser-side SDK declarations for TPI 3.0 Workbench Views (`tpi-view.d.mts`).
 *
 * Provides:
 *   1. Automatic `--tianshu-*` live theme & glass token CSS variable injection (`hello` + `theme` events);
 *   2. Direct `MessagePort` + `window.postMessage` RPC client with raw `Uint8Array` binary transfer;
 *   3. Custom Editor (`open`, `save`, `revert`, `undo`, `redo`, `edit`) lifecycle & dirty (`•`) state hooks.
 */

export type TpiColorScheme = 'light' | 'dark';

export interface TpiThemeState {
  colorScheme: TpiColorScheme;
  glass?: boolean;
  tokens: Record<string, string>;
}

export interface TpiHelloPayload {
  pluginId: string;
  view: string;
  context: unknown;
  tpiVersion?: string;
  originId?: string | null;
  coi?: boolean;
  fullBleed?: boolean;
  colorScheme?: TpiColorScheme;
  glass?: boolean;
  tokens?: Record<string, string>;
  theme?: TpiThemeState;
  devMode?: boolean;
}

export interface TpiViewCallOptions {
  /** Optional raw binary payload sent without base64/JSON serialization bloat. */
  binary?: Uint8Array;
  /** Transfer the underlying ArrayBuffer when using a dedicated MessagePort. */
  transfer?: boolean;
  /** Request timeout in milliseconds (default 30_000). */
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface TpiViewCallReply<T = unknown> {
  value: T;
  binary?: Uint8Array;
}

export interface TpiCustomEditorLifecycleContext {
  filePath: string;
  text?: string;
  binary?: Uint8Array;
  payload?: Record<string, unknown>;
}

export interface TpiCustomEditorSaveResult {
  text?: string;
  binary?: Uint8Array;
}

export interface TpiViewCustomEditorHooks {
  onOpen?(ctx: TpiCustomEditorLifecycleContext): void | Promise<void>;
  onSave?(ctx: { filePath: string }): TpiCustomEditorSaveResult | void | Promise<TpiCustomEditorSaveResult | void>;
  onRevert?(ctx: TpiCustomEditorLifecycleContext): void | Promise<void>;
  onUndo?(ctx: { filePath: string }): void | Promise<void>;
  onRedo?(ctx: { filePath: string }): void | Promise<void>;
  onApplyEdit?(ctx: TpiCustomEditorLifecycleContext): void | Promise<void>;
  /** Automatically bind Cmd/Ctrl+S and Cmd/Ctrl+Z (+ Shift+Z) inside the view iframe (default: true). */
  bindShortcuts?: boolean;
}

export type TpiEditorAction = 'save' | 'undo' | 'redo' | 'revert';

export interface TpiVisibilityState {
  visible: boolean;
  reducedMotion?: boolean;
}

export interface TpiCustomEditorBinding {
  /** Notifies the Tianshu tab bar whether the current document has unsaved edits (`•`). */
  markDirty(dirty: boolean): void;
  /** Triggers a host save cycle programmatically. */
  requestSave(): Promise<unknown>;
  /** Requests a host CustomEditor action (`save` | `undo` | `redo` | `revert`) cleanly from inside the iframe. */
  emitEditorAction(action: TpiEditorAction): void;
  dispose(): void;
}

export interface TpiViewClientOptions {
  /** Automatically inject `--tianshu-*` CSS variables and `data-theme` on `:root` (default: true). */
  autoTheme?: boolean;
  /** Default RPC timeout in milliseconds (default: 30_000). */
  defaultTimeoutMs?: number;
  /** Optional window/parent/document overrides for headless or Node unit tests. */
  env?: {
    window?: Pick<Window, 'addEventListener' | 'removeEventListener'>;
    parent?: { postMessage(message: unknown, targetOrigin?: string, transfer?: Transferable[]): void };
    document?: Document;
  };
}

export interface TpiViewClient {
  /** Sends `{ tpi: 'view', type: 'ready' }` and resolves with the host's initial `hello` context. */
  ready(): Promise<TpiHelloPayload>;
  /** Calls `ui.onMessage` on the plugin daemon and returns `{ value, binary }`. */
  call<T = unknown>(message: unknown, options?: TpiViewCallOptions): Promise<TpiViewCallReply<T>>;
  /** Convenience wrapper over `call()` returning `reply.value` directly. */
  ask<T = unknown>(message: unknown, binary?: Uint8Array): Promise<T>;
  /** Subscribes to daemon `host.ui.post(view, message, binary)` pushes. Returns an unsubscribe callback. */
  onPush(listener: (message: unknown, binary?: Uint8Array) => void): () => void;
  /** Subscribes to live `--tianshu-*` theme/glass updates (fires immediately if already received). */
  onThemeChange(listener: (theme: TpiThemeState) => void): () => void;
  /** Subscribes to reactive `{ tpi: 'host', type: 'context' }` updates (fires immediately if already received). */
  onContext(listener: (context: unknown) => void): () => void;
  /** Returns the latest reactive host context payload. */
  getContext(): unknown;
  /** Subscribes to host visibility / reduced-motion changes (`PluginAmbientLayer` & `retainContextWhenHidden`). */
  onVisibilityChange(listener: (state: TpiVisibilityState) => void): () => void;
  /** Emits a CustomEditor action (`save` | `undo` | `redo` | `revert`) to the Tianshu host frame. */
  emitEditorAction(action: TpiEditorAction): void;
  /** Returns the latest active theme snapshot. */
  getTheme(): TpiThemeState;
  /** Requests bounded panel/card height (`0..4000`) for inline cards and popovers. */
  resize(height: number): void;
  /** Registers Custom Editor save / undo / redo / revert lifecycle hooks and dirty indicator management. */
  registerCustomEditor(hooks: TpiViewCustomEditorHooks): TpiCustomEditorBinding;
  /** Whether a dedicated binary-capable `MessagePort` has been established with the host. */
  hasDirectPort(): boolean;
  dispose(): void;
}

export function sanitizeThemeTokens(tokens: Record<string, unknown>): Record<string, string>;
export function applyThemeTokensToDocument(doc: Document, theme: TpiThemeState): string;
export function createTpiViewClient(options?: TpiViewClientOptions): TpiViewClient;
