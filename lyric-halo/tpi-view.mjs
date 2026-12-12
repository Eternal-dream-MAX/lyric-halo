/**
 * Browser-side SDK helper for TPI 3.0 Views (`tpi-view.mjs`).
 *
 * Zero-dependency ESM module designed for `tpi-view://` and `<originId>.localhost` COI views:
 *   - Automatic 0ms `--tianshu-*` theme & glass token CSS injection;
 *   - Direct `MessagePort` + `window.postMessage` RPC client with raw `Uint8Array` binary payloads;
 *   - Custom Editor save / undo / redo / revert lifecycle hooks & tab dirty-state (`•`) synchronization.
 */

const TOKEN_NAME_RE = /^--[A-Za-z0-9][A-Za-z0-9-]{0,95}$/;
const UNSAFE_VALUE_RE = /[;{}<>\\]|url\s*\(|expression\s*\(|javascript:/i;
const MAX_VIEW_HEIGHT = 4000;

export function sanitizeThemeTokens(tokens) {
  const clean = Object.create(null);
  if (!tokens || typeof tokens !== 'object') return clean;
  for (const [rawKey, rawVal] of Object.entries(tokens)) {
    const key = rawKey.startsWith('--') ? rawKey : `--tianshu-${rawKey}`;
    if (!TOKEN_NAME_RE.test(key)) continue;
    const val = String(rawVal ?? '').trim();
    if (!val || val.length > 240 || UNSAFE_VALUE_RE.test(val)) continue;
    clean[key] = val;
    if (!key.startsWith('--tianshu-')) {
      const aliased = `--tianshu-${key.slice(2)}`;
      if (TOKEN_NAME_RE.test(aliased) && !(aliased in clean)) clean[aliased] = val;
    }
  }
  return clean;
}

export function applyThemeTokensToDocument(doc, theme) {
  const scheme = theme?.colorScheme === 'dark' ? 'dark' : 'light';
  const glass = Boolean(theme?.glass);
  const clean = sanitizeThemeTokens(theme?.tokens ?? {});
  const declarations = Object.entries(clean).map(([k, v]) => `  ${k}: ${v};`).join('\n');
  const css = `:root {\n  color-scheme: ${scheme};\n${declarations ? declarations + '\n' : ''}}`;

  if (!doc) return css;
  const root = doc.documentElement;
  if (root) {
    if (root.dataset) {
      root.dataset.theme = scheme;
      root.dataset.tianshuScheme = scheme;
      root.dataset.tianshuGlass = glass ? 'true' : 'false';
    } else if (typeof root.setAttribute === 'function') {
      root.setAttribute('data-theme', scheme);
      root.setAttribute('data-tianshu-scheme', scheme);
      root.setAttribute('data-tianshu-glass', glass ? 'true' : 'false');
    }
    if (root.style) {
      if (typeof root.style.setProperty === 'function') root.style.setProperty('color-scheme', scheme);
      else root.style.colorScheme = scheme;
    }
  }

  // Prefer constructed CSSStyleSheet when available, falling back to <style data-tpi-theme>.
  if (typeof globalThis.CSSStyleSheet === 'function' && Array.isArray(doc.adoptedStyleSheets)) {
    try {
      if (!doc.__tpiThemeSheet) {
        doc.__tpiThemeSheet = new globalThis.CSSStyleSheet();
        doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, doc.__tpiThemeSheet];
      }
      doc.__tpiThemeSheet.replaceSync(css);
      return css;
    } catch {
      // Fall through to <style> tag
    }
  }
  if (typeof doc.querySelector === 'function' && typeof doc.createElement === 'function') {
    let styleEl = doc.querySelector('style[data-tpi-theme]');
    if (!styleEl) {
      styleEl = doc.createElement('style');
      styleEl.setAttribute('data-tpi-theme', '3.0');
      (doc.head ?? doc.documentElement)?.appendChild(styleEl);
    }
    styleEl.textContent = css;
  }
  return css;
}

function toUint8Array(binary) {
  if (!binary) return undefined;
  if (binary instanceof Uint8Array) return binary;
  if (binary instanceof ArrayBuffer) return new Uint8Array(binary);
  if (ArrayBuffer.isView(binary)) return new Uint8Array(binary.buffer, binary.byteOffset, binary.byteLength);
  return undefined;
}

export function createTpiViewClient(options = {}) {
  const autoTheme = options.autoTheme !== false;
  const defaultTimeoutMs = Number.isFinite(options.defaultTimeoutMs) ? options.defaultTimeoutMs : 30_000;
  const win = options.env?.window ?? (typeof window !== 'undefined' ? window : null);
  const hostParent = options.env?.parent ?? (typeof parent !== 'undefined' ? parent : null);
  const doc = options.env?.document ?? (typeof document !== 'undefined' ? document : null);

  let nextId = 1;
  let disposed = false;
  let directPort = null;
  let helloPayload = null;
  let helloResolve = null;
  const helloPromise = new Promise(resolve => { helloResolve = resolve; });

  let themeState = { colorScheme: 'light', glass: false, tokens: {} };
  let currentContext = null;
  let visibilityState = { visible: true, reducedMotion: false };
  let activeFilePath = '';
  const pending = new Map();
  const pushListeners = new Set();
  const themeListeners = new Set();
  const contextListeners = new Set();
  const visibilityListeners = new Set();
  const editorBindings = new Set();
  const VALID_EDITOR_ACTIONS = new Set(['save', 'undo', 'redo', 'revert']);

  function sendEnvelope(payload, transfer = []) {
    if (disposed) return;
    if (directPort) {
      directPort.postMessage(payload, transfer);
      return;
    }
    if (hostParent && typeof hostParent.postMessage === 'function') {
      hostParent.postMessage(payload, '*', transfer);
    }
  }

  function updateTheme(rawTheme) {
    const scheme = rawTheme?.colorScheme === 'dark' ? 'dark' : 'light';
    const glass = Boolean(rawTheme?.glass);
    const sanitized = sanitizeThemeTokens(rawTheme?.tokens ?? {});
    themeState = { colorScheme: scheme, glass, tokens: sanitized };
    if (autoTheme && doc) applyThemeTokensToDocument(doc, themeState);
    for (const listener of themeListeners) listener(themeState);
  }

  async function dispatchEditorEvent(data, binary) {
    if (!editorBindings.size) return;
    const action = String(data.type ?? '').slice('editor:'.length);
    if (typeof data.filePath === 'string' && data.filePath) activeFilePath = data.filePath;
    for (const hooks of editorBindings) {
      try {
        let out;
        if (action === 'open' && typeof hooks.onOpen === 'function') {
          await hooks.onOpen({ filePath: activeFilePath, text: data.text, binary, payload: data.payload });
        } else if (action === 'save' && typeof hooks.onSave === 'function') {
          out = await hooks.onSave({ filePath: activeFilePath });
        } else if (action === 'revert' && typeof hooks.onRevert === 'function') {
          await hooks.onRevert({ filePath: activeFilePath, text: data.text, binary, payload: data.payload });
        } else if (action === 'undo' && typeof hooks.onUndo === 'function') {
          await hooks.onUndo({ filePath: activeFilePath });
        } else if (action === 'redo' && typeof hooks.onRedo === 'function') {
          await hooks.onRedo({ filePath: activeFilePath });
        } else if (action === 'edit' && typeof hooks.onApplyEdit === 'function') {
          await hooks.onApplyEdit({ filePath: activeFilePath, text: data.text, binary, payload: data.payload });
        }
        if (data.requestId !== undefined) {
          const outBytes = toUint8Array(out?.binary);
          sendEnvelope({
            tpi: 'view',
            type: 'editor:reply',
            requestId: data.requestId,
            ok: true,
            value: out ? { text: out.text } : null,
            ...(outBytes ? { binary: outBytes } : {}),
          });
        }
      } catch (err) {
        if (data.requestId !== undefined) {
          sendEnvelope({
            tpi: 'view',
            type: 'editor:reply',
            requestId: data.requestId,
            ok: false,
            error: String(err?.message ?? err).slice(0, 500),
          });
        }
      }
    }
  }

  function handleInbound(data, ports) {
    if (!data || typeof data !== 'object') return;
    if (data.tpi === 'port' && ports && ports[0]) {
      if (directPort && directPort !== ports[0] && typeof directPort.close === 'function') directPort.close();
      directPort = ports[0];
      directPort.onmessage = ev => handleInbound(ev.data, ev.ports);
      if (typeof directPort.start === 'function') directPort.start();
      return;
    }
    if (data.tpi !== 'host') return;
    const binary = toUint8Array(data.binary);

    if (data.type === 'hello') {
      const incomingTheme = data.theme ?? ((data.tokens || data.colorScheme) ? data : null);
      if (incomingTheme) updateTheme(incomingTheme);
      helloPayload = {
        pluginId: String(data.pluginId ?? ''),
        view: String(data.view ?? ''),
        context: data.context ?? null,
        ...(incomingTheme
          ? {
              colorScheme: themeState.colorScheme,
              glass: themeState.glass,
              tokens: themeState.tokens,
              theme: { colorScheme: themeState.colorScheme, glass: themeState.glass, tokens: themeState.tokens },
            }
          : {}),
        ...(typeof data.tpiVersion === 'string' ? { tpiVersion: data.tpiVersion } : {}),
        ...(typeof data.originId === 'string' || data.originId === null ? { originId: data.originId } : {}),
        ...(typeof data.coi === 'boolean' ? { coi: data.coi } : {}),
        ...(typeof data.fullBleed === 'boolean' ? { fullBleed: data.fullBleed } : {}),
        ...(typeof data.devMode === 'boolean' ? { devMode: data.devMode } : {}),
      };
      currentContext = data.context ?? null;
      if (typeof data.context?.filePath === 'string') activeFilePath = data.context.filePath;
      for (const listener of contextListeners) listener(currentContext);
      helloResolve?.(helloPayload);
      return;
    }

    if (data.type === 'context') {
      currentContext = data.context ?? null;
      if (typeof data.context?.filePath === 'string') activeFilePath = data.context.filePath;
      for (const listener of contextListeners) listener(currentContext);
      return;
    }

    if (data.type === 'visibility') {
      visibilityState = {
        visible: Boolean(data.visible),
        ...(typeof data.reducedMotion === 'boolean' ? { reducedMotion: data.reducedMotion } : { reducedMotion: visibilityState.reducedMotion }),
      };
      for (const listener of visibilityListeners) listener({ ...visibilityState });
      return;
    }

    if (data.type === 'theme') {
      updateTheme(data.theme ?? data);
      return;
    }

    if (data.type === 'reply') {
      const waiter = pending.get(data.id);
      if (!waiter) return;
      pending.delete(data.id);
      waiter.cleanup();
      if (data.ok) waiter.resolve({ value: data.value, ...(binary ? { binary } : {}) });
      else waiter.reject(new Error(String(data.error ?? 'Host RPC failed')));
      return;
    }

    if (typeof data.type === 'string' && data.type.startsWith('editor:')) {
      void dispatchEditorEvent(data, binary);
      return;
    }

    if (data.type === 'push') {
      if (data.message && typeof data.message === 'object' && typeof data.message.type === 'string' && data.message.type.startsWith('editor:')) {
        void dispatchEditorEvent(data.message, binary);
        return;
      }
      for (const listener of pushListeners) listener(data.message, binary);
    }
  }

  function onWindowMessage(event) {
    if (hostParent && event.source && event.source !== hostParent) return;
    handleInbound(event.data, event.ports);
  }

  if (win && typeof win.addEventListener === 'function') {
    win.addEventListener('message', onWindowMessage);
  }

  let readySent = false;
  function ready() {
    if (!readySent) {
      readySent = true;
      sendEnvelope({ tpi: 'view', type: 'ready' });
    }
    return helloPromise;
  }

  function call(message, callOptions = {}) {
    if (disposed) return Promise.reject(new Error('TPI view client is disposed'));
    if (!readySent) void ready();
    const id = nextId++;
    const binary = toUint8Array(callOptions.binary);
    const timeoutMs = Number.isFinite(callOptions.timeoutMs) ? callOptions.timeoutMs : defaultTimeoutMs;
    const signal = callOptions.signal;
    if (signal?.aborted) return Promise.reject(signal.reason ?? new Error('Aborted'));

    return new Promise((resolve, reject) => {
      let timer;
      const onAbort = () => {
        pending.delete(id);
        cleanup();
        reject(signal?.reason ?? new Error('Aborted'));
      };
      const cleanup = () => {
        if (timer) clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
      };
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          pending.delete(id);
          cleanup();
          reject(new Error(`TPI view call #${id} timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      pending.set(id, { resolve, reject, cleanup });

      const transfer = [];
      if (binary && callOptions.transfer && directPort && binary.byteOffset === 0 && binary.byteLength === binary.buffer.byteLength) {
        transfer.push(binary.buffer);
      }
      sendEnvelope({ tpi: 'view', type: 'post', id, message: message ?? null, ...(binary ? { binary } : {}) }, transfer);
    });
  }

  async function ask(message, binary) {
    const reply = await call(message, binary ? { binary } : undefined);
    return reply.value;
  }

  function onPush(listener) {
    pushListeners.add(listener);
    return () => { pushListeners.delete(listener); };
  }

  function onThemeChange(listener) {
    themeListeners.add(listener);
    if (helloPayload) listener(themeState);
    return () => { themeListeners.delete(listener); };
  }

  function onContext(listener) {
    contextListeners.add(listener);
    if (helloPayload) listener(currentContext);
    return () => { contextListeners.delete(listener); };
  }

  function onVisibilityChange(listener) {
    visibilityListeners.add(listener);
    return () => { visibilityListeners.delete(listener); };
  }

  function emitEditorAction(action) {
    if (!VALID_EDITOR_ACTIONS.has(action)) return;
    sendEnvelope({ tpi: 'view', type: 'editor-action', action });
  }

  function resize(height) {
    if (!Number.isFinite(height)) return;
    const bounded = Math.max(0, Math.min(MAX_VIEW_HEIGHT, Math.round(height)));
    sendEnvelope({ tpi: 'view', type: 'resize', height: bounded });
  }

  function registerCustomEditor(hooks = {}) {
    editorBindings.add(hooks);
    const onKeyDown = event => {
      const mod = event.metaKey || event.ctrlKey;
      if (!mod) return;
      const key = String(event.key ?? '').toLowerCase();
      if (key === 's') {
        event.preventDefault?.();
        if (typeof hooks.onSave === 'function') void requestSave();
        else emitEditorAction('save');
      } else if (key === 'z' && event.shiftKey) {
        event.preventDefault?.();
        if (typeof hooks.onRedo === 'function') void hooks.onRedo({ filePath: activeFilePath });
        else emitEditorAction('redo');
      } else if (key === 'z') {
        event.preventDefault?.();
        if (typeof hooks.onUndo === 'function') void hooks.onUndo({ filePath: activeFilePath });
        else emitEditorAction('undo');
      }
    };
    if (hooks.bindShortcuts !== false && win && typeof win.addEventListener === 'function') {
      win.addEventListener('keydown', onKeyDown);
    }

    function markDirty(dirty) {
      sendEnvelope({ tpi: 'view', type: 'editor-dirty', filePath: activeFilePath, dirty: Boolean(dirty) });
    }

    async function requestSave() {
      const saved = typeof hooks.onSave === 'function' ? await hooks.onSave({ filePath: activeFilePath }) : undefined;
      const binary = toUint8Array(saved?.binary);
      const reply = await call(
        { type: 'editor:save', filePath: activeFilePath, ...(saved?.text !== undefined ? { text: saved.text } : {}) },
        binary ? { binary } : undefined,
      );
      markDirty(false);
      return reply.value;
    }

    return {
      markDirty,
      requestSave,
      emitEditorAction,
      dispose() {
        editorBindings.delete(hooks);
        if (hooks.bindShortcuts !== false && win && typeof win.removeEventListener === 'function') {
          win.removeEventListener('keydown', onKeyDown);
        }
      },
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (win && typeof win.removeEventListener === 'function') {
      win.removeEventListener('message', onWindowMessage);
    }
    if (directPort && typeof directPort.close === 'function') directPort.close();
    directPort = null;
    for (const [, waiter] of pending) {
      waiter.cleanup();
      waiter.reject(new Error('TPI view client disposed'));
    }
    pending.clear();
    pushListeners.clear();
    themeListeners.clear();
    contextListeners.clear();
    visibilityListeners.clear();
    editorBindings.clear();
  }

  return {
    ready,
    call,
    ask,
    onPush,
    onThemeChange,
    onContext,
    getContext: () => currentContext,
    onVisibilityChange,
    emitEditorAction,
    getTheme: () => ({ colorScheme: themeState.colorScheme, glass: themeState.glass, tokens: { ...themeState.tokens } }),
    resize,
    registerCustomEditor,
    hasDirectPort: () => Boolean(directPort),
    dispose,
  };
}
