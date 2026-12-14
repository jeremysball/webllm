// The modal is also the viewport fallback when the Fullscreen API is absent
// or denied. It never owns inference or starts a second animation loop.
export function bindOrbFullscreen(canvas, changed) {
  const trigger = canvas.closest('button');
  const dialog = document.querySelector('#orb-fullscreen');
  const close = dialog.querySelector('button');
  const root = document.documentElement;
  let press, hold, single, suppressClick = false, native = false;
  let dismissPointer = false;
  let origin;

  function cancelHold() {
    clearTimeout(hold);
    press = undefined;
  }
  function open() {
    if (dialog.open) return;
    clearTimeout(single);
    cancelHold();
    const box = canvas.getBoundingClientRect();
    origin = {x: box.x + box.width / 2, y: box.y + box.height / 2,
      radius: Math.min(box.width, box.height) * .4, time: performance.now()};
    dismissPointer = false;
    dialog.showModal();
    changed();
    root.requestFullscreen?.().then(() => {
      if (!dialog.open) {
        if (document.fullscreenElement === root) void document.exitFullscreen().catch(() => {});
      } else native = document.fullscreenElement === root;
    }).catch(() => {});
  }
  function dismiss() {
    if (!dialog.open) return;
    dialog.close();
    if (native && document.fullscreenElement === root) void document.exitFullscreen().catch(() => {});
    native = false;
    trigger.focus({preventScroll: true});
    changed();
  }
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    dismiss();
  });
  close.addEventListener('pointerdown', () => { dismissPointer = true; });
  close.addEventListener('pointercancel', () => { dismissPointer = false; });
  close.addEventListener('click', event => {
    // The touch that opened the modal can release onto this button.
    if (event.detail === 0 || dismissPointer) dismiss();
    dismissPointer = false;
  });
  document.addEventListener('fullscreenchange', () => {
    if (native && document.fullscreenElement !== root) dismiss();
    changed();
  });
  trigger.addEventListener('keydown', event => {
    if (!event.shiftKey || !['Enter', ' '].includes(event.key)) return;
    event.preventDefault();
    if (!event.repeat) open();
  });
  canvas.addEventListener('pointerdown', event => {
    suppressClick = false;
    cancelHold();
    if (event.pointerType !== 'touch' || !event.isPrimary) return;
    press = {id: event.pointerId, x: event.clientX, y: event.clientY};
    hold = setTimeout(() => {
      suppressClick = true;
      open();
    }, 500);
  });
  function cancelGesture() {
    if (press) suppressClick = true;
    cancelHold();
  }
  window.addEventListener('pointermove', event => {
    if (event.pointerId === press?.id &&
        Math.hypot(event.clientX - press.x, event.clientY - press.y) > 10) cancelGesture();
  }, {passive: true});
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    window.addEventListener(type, event => {
      if (event.pointerId !== press?.id) return;
      if (type === 'pointerup') cancelHold();
      else cancelGesture();
    }, {passive: true});
  }
  window.addEventListener('scroll', cancelGesture, {capture: true, passive: true});
  canvas.addEventListener('contextmenu', event => {
    if (press || suppressClick) event.preventDefault();
  });
  canvas.addEventListener('click', event => {
    event.stopPropagation();
    if (suppressClick) return;
    if (event.pointerType === 'touch') trigger.click();
    else {
      clearTimeout(single);
      if (event.detail === 1) single = setTimeout(() => trigger.click(), 300);
    }
  });
  canvas.addEventListener('dblclick', open);
  window.visualViewport?.addEventListener('resize', changed);
  return {dialog, origin: () => origin};
}
