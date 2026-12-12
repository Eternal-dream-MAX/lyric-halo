// Lyra host integration for the lyric-halo ambient view only. Install before setting src.
export function guardAmbientFrame(frame, pluginOrigin) {
  const origin = new URL(pluginOrigin).origin;
  if (origin === 'null') throw new Error('Expected a non-opaque plugin origin');
  let pending;
  let timeout;
  function hide() {
    frame.style.opacity = '0';
    clearTimeout(timeout);
    pending?.close();
    pending = null;
  }

  function probe() {
    hide();
    const { port1, port2 } = new MessageChannel();
    pending = port1;
    timeout = setTimeout(hide, 10000);
    port1.onmessage = event => {
      if (port1 !== pending || event.data !== 'lyric-halo:ready') return;
      clearTimeout(timeout);
      port1.close();
      pending = null;
      frame.style.opacity = '1';
    };
    frame.contentWindow.postMessage({ type: 'lyric-halo:probe' }, origin, [port2]);
  }

  hide();
  frame.style.pointerEvents = 'none';
  frame.style.colorScheme = 'only light';
  frame.addEventListener('load', probe);
  return {
    hide,
    dispose() {
      frame.removeEventListener('load', probe);
      hide();
    },
  };
}
