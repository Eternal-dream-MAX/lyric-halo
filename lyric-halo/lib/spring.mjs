export function springStep(current, velocity, target, dt, options = {}) {
  const stiffness = options.stiffness ?? 190;
  const damping = options.damping ?? 16;
  const mass = options.mass ?? 1;
  const force = -stiffness * (current - target) - damping * velocity;
  const nextVelocity = velocity + (force / mass) * dt;
  const next = current + nextVelocity * dt;
  return { value: next, velocity: nextVelocity };
}

export function dockPosition({ width, height, cardW, cardH, mode = 'auto', dockX = 1, dockY = 1, reserveTop = 72, reserveBottom = 140, margin = 20 }) {
  const maxX = Math.max(margin, width - cardW - margin);
  const y = Math.max(reserveTop, height - reserveBottom - cardH);
  if (mode === 'custom') return {
    x: margin + (maxX - margin) * dockX,
    y: reserveTop + (y - reserveTop) * dockY,
  };
  const thread = Math.min(780, width * 0.62);
  const sideRoom = Math.max(0, (width - thread) / 2);
  const canDockSide = sideRoom >= cardW + margin;
  let x;
  if (mode === 'left') x = margin;
  else if (mode === 'right') x = maxX;
  else if (mode === 'auto' && canDockSide) x = maxX;
  else x = (width - cardW) / 2;
  return {
    x: Math.min(maxX, Math.max(margin, x)),
    y: Math.min(Math.max(reserveTop, height - reserveBottom - cardH), Math.max(reserveTop, y)),
  };
}
