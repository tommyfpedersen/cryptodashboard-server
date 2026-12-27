function initCardOrder() {
  const section = document.querySelector(".section");
  if (!section) return;
  const cards = [...section.children].filter(card => card.classList.contains("card"));
  if (cards.length < 2) return;
  const status = document.createElement("p");
  status.className = "card-order-status";
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  status.hidden = true;
  document.body.append(status);
  let savedOrder = [];
  let statusTimer;
  let drag;
  let scrollFrame;
  let enabled = false;
  const canOrder = () => dashboardPremiumAccess.isActive();
  const title = card => card.querySelector(".card-title")?.textContent.trim() || card.id;
  const currentCards = () => [...section.children].filter(card => card.classList.contains("card"));
  const visibleCards = () => currentCards().filter(card => !card.classList.contains("hide") && !card.hidden);
  function announce(message, failure = false) {
    clearTimeout(statusTimer);
    status.textContent = message;
    status.hidden = false;
    if (!failure) statusTimer = setTimeout(() => { status.hidden = true; }, 3500);
  }
  if (cards.some(card => !card.id) || new Set(cards.map(card => card.id)).size !== cards.length) {
    console.error("Card reordering requires unique card IDs.");
    announce("Cards cannot be reordered because their identifiers are not unique.", true);
    return;
  }
  function restore() {
    try {
      const order = canOrder() ? dashboardBoards.getOrder() : [];
      if (!Array.isArray(order) || order.some(id => typeof id !== "string" || !id) ||
          new Set(order).size !== order.length) throw new Error("Invalid saved card order");
      savedOrder = order;
      const byId = new Map(cards.map(card => [card.id, card]));
      const restored = order.map(id => byId.get(id)).filter(Boolean);
      const known = new Set(restored);
      const desired = [...restored, ...cards.filter(card => !known.has(card))];
      if (currentCards().some((card, index) => card !== desired[index])) section.append(...desired);
    } catch (error) {
      console.error("Failed to restore card order:", error);
      announce("Saved card order could not be loaded. Using the default order.", true);
    }
  }
  restore();
  function save(card) {
    const ids = currentCards().map(item => item.id);
    const present = new Set(ids);
    let index = 0;
    // Retain positions for cards from networks temporarily absent from this page.
    const order = savedOrder.map(id => present.has(id) ? ids[index++] : id);
    order.push(...ids.slice(index));
    try {
      dashboardBoards.setOrder(order);
      savedOrder = order;
      const visible = visibleCards();
      announce(`${title(card)} moved to position ${visible.indexOf(card) + 1} of ${visible.length}. Order saved in this browser.`);
    } catch (error) {
      console.error("Failed to save card order:", error);
      announce("Card moved, but its order could not be saved. Refreshing may reset the order.", true);
    }
  }
  function clearTarget() {
    drag?.target?.classList.remove("card-drop-before", "card-drop-after");
    if (drag) drag.target = null;
  }
  function updateTarget() {
    if (!drag?.moved) return;
    clearTarget();
    const target = document.elementFromPoint(drag.x, drag.y)?.closest(".card");
    if (!target || target === drag.card || target.parentElement !== section ||
        target.classList.contains("hide") || target.hidden) return;
    const rect = target.getBoundingClientRect();
    const source = drag.card.getBoundingClientRect();
    drag.after = Math.abs(rect.top - source.top) < 10
      ? drag.x > rect.left + rect.width / 2
      : drag.y > rect.top + rect.height / 2;
    drag.target = target;
    target.classList.add(drag.after ? "card-drop-after" : "card-drop-before");
  }
  function scroll() {
    if (!drag) return;
    const amount = drag.y < 48 ? -20 : drag.y > window.innerHeight - 48 ? 20 : 0;
    if (amount) {
      window.scrollBy(0, amount);
      updateTarget();
    }
    scrollFrame = requestAnimationFrame(scroll);
  }
  function finish(commit, restoreFocus = true) {
    if (!drag) return;
    const { card, handle, pointerId, target, after, moved } = drag;
    if (commit && !canOrder()) {
      commit = false;
      announce("An active premium subscription is required to reorder cards.", true);
    }
    clearTarget();
    drag = null;
    cancelAnimationFrame(scrollFrame);
    card.classList.remove("card-reordering");
    if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
    if (commit && moved && target) {
      const previous = currentCards();
      section.insertBefore(card, after ? target.nextSibling : target);
      if (currentCards().some((item, index) => item !== previous[index])) save(card);
    }
    if (restoreFocus) handle.focus({ preventScroll: true });
  }
  cards.forEach(card => {
    const handle = document.createElement("button");
    handle.type = "button";
    handle.className = "card-reorder-handle";
    handle.title = "Drag to reorder. Arrow keys move earlier/later; Home/End move first/last. Escape cancels dragging.";
    handle.setAttribute("aria-label", `Move ${title(card)}. Drag or use arrow keys; Home and End move first and last.`);
    handle.innerHTML = '<svg width="14" height="18" viewBox="0 0 14 18" fill="currentColor" aria-hidden="true"><circle cx="4" cy="4" r="1.5"/><circle cx="10" cy="4" r="1.5"/><circle cx="4" cy="9" r="1.5"/><circle cx="10" cy="9" r="1.5"/><circle cx="4" cy="14" r="1.5"/><circle cx="10" cy="14" r="1.5"/></svg>';
    card.append(handle);
    handle.addEventListener("pointerdown", event => {
      if (!canOrder()) {
        announce("An active premium subscription is required to reorder cards.", true);
        return;
      }
      if (event.button !== 0 || !event.isPrimary || drag) return;
      event.preventDefault();
      handle.focus({ preventScroll: true });
      drag = { card, handle, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY,
        x: event.clientX, y: event.clientY, moved: false, target: null };
      handle.setPointerCapture(event.pointerId);
      card.classList.add("card-reordering");
    });
    handle.addEventListener("pointermove", event => {
      if (!drag || drag.pointerId !== event.pointerId) return;
      drag.x = event.clientX;
      drag.y = event.clientY;
      if (!drag.moved && Math.hypot(drag.x - drag.startX, drag.y - drag.startY) < 6) return;
      event.preventDefault();
      if (!drag.moved) {
        drag.moved = true;
        scrollFrame = requestAnimationFrame(scroll);
      }
      updateTarget();
    });
    handle.addEventListener("pointerup", event => {
      if (drag?.pointerId === event.pointerId) finish(true);
    });
    for (const name of ["pointercancel", "lostpointercapture"]) {
      handle.addEventListener(name, event => {
        if (drag?.pointerId === event.pointerId) finish(false);
      });
    }
    handle.addEventListener("keydown", event => {
      if (!canOrder()) {
        announce("An active premium subscription is required to reorder cards.", true);
        return;
      }
      if (drag || event.altKey || event.ctrlKey || event.metaKey) return;
      const visible = visibleCards();
      const index = visible.indexOf(card);
      if (index < 0) return;
      let destination;
      if (event.key === "ArrowLeft" || event.key === "ArrowUp") destination = index - 1;
      else if (event.key === "ArrowRight" || event.key === "ArrowDown") destination = index + 1;
      else if (event.key === "Home") destination = 0;
      else if (event.key === "End") destination = visible.length - 1;
      else return;
      event.preventDefault();
      const target = visible[destination];
      if (!target || target === card) return;
      section.insertBefore(card, destination > index ? target.nextSibling : target);
      handle.focus({ preventScroll: true });
      card.scrollIntoView({ block: "nearest", inline: "nearest" });
      save(card);
    });
  });
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && drag) {
      event.preventDefault();
      finish(false);
      announce("Card move cancelled.");
    }
  });
  document.addEventListener("dashboard-board-changed", () => {
    finish(false, false);
    clearTimeout(statusTimer);
    status.hidden = true;
    restore();
  });
  dashboardPremiumAccess.subscribe(access => {
    const nextEnabled = access.premiumActive && canOrder();
    for (const card of cards) {
      const handle = card.querySelector(".card-reorder-handle");
      handle.hidden = !nextEnabled;
      handle.disabled = !nextEnabled;
    }
    if (enabled !== nextEnabled || !nextEnabled) {
      finish(false, false);
      clearTimeout(statusTimer);
      status.hidden = true;
      restore();
    }
    enabled = nextEnabled;
  });
}
