// tooltip.js — one styled tooltip for every element with data-tip, in place of the
// browser's own. data-tip is the text; data-tip-title and data-tip-foot are optional.
(() => {
  const GAP = 8;

  // Where to put a tip of this size: centred above the target, below it if there is
  // no room above, and always inside the viewport sideways.
  function place(target, tip, view) {
    const above = target.top - tip.height - GAP;
    const below = above < GAP;
    const centred = target.left + target.width / 2 - tip.width / 2;
    return {
      left: Math.round(Math.max(GAP, Math.min(centred, view.width - tip.width - GAP))),
      top: Math.round(below ? target.bottom + GAP : above),
      below,
    };
  }

  if (typeof module !== 'undefined') module.exports = { place };
  if (typeof document === 'undefined' || !document.body) return;

  const tip = document.createElement('div');
  tip.id = 'tooltip';
  tip.setAttribute('role', 'tooltip');
  tip.hidden = true;
  const parts = ['tip-title', 'tip-text', 'tip-foot'].map((name) => {
    const part = document.createElement('div');
    part.className = name;
    tip.append(part);
    return part;
  });
  document.body.append(tip);
  let anchor = null;

  function hide() {
    anchor?.removeAttribute('aria-describedby');
    anchor = null;
    tip.hidden = true;
  }

  function show(target) {
    if (target === anchor) return;
    hide();
    anchor = target;
    ['data-tip-title', 'data-tip', 'data-tip-foot'].forEach((name, i) => {
      const text = target.getAttribute(name) || '';
      parts[i].textContent = text;
      parts[i].hidden = !text;
    });
    tip.hidden = false;
    // Measured at the left edge, so that its width does not depend on where it was.
    tip.style.left = '0px';
    tip.style.top = '0px';
    const at = place(target.getBoundingClientRect(), tip.getBoundingClientRect(),
      { width: document.documentElement.clientWidth });
    tip.style.left = `${at.left}px`;
    tip.style.top = `${at.top}px`;
    target.setAttribute('aria-describedby', tip.id);
  }

  const find = (node) => node?.closest?.('[data-tip]') || null;
  document.addEventListener('pointerover', (e) => {
    const target = find(e.target);
    if (target) show(target);
    else hide();
  });
  document.addEventListener('focusin', (e) => {
    const target = find(e.target);
    if (target && e.target.matches(':focus-visible')) show(target);
  });
  document.addEventListener('focusout', hide);
  document.addEventListener('pointerleave', hide);
  // A pressed control has said what it does; a tapped chart mark keeps its value.
  document.addEventListener('click', (e) => { if (e.target.closest('button, select, a')) hide(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hide(); });
  window.addEventListener('scroll', hide, true);
  window.addEventListener('resize', hide);
  // A redraw can remove the element the tip belongs to.
  new MutationObserver(() => { if (anchor && !anchor.isConnected) hide(); })
    .observe(document.body, { childList: true, subtree: true });
})();
