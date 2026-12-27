let dashboardBoards;

function initDashboardBoards(settings) {
  const tabs = document.getElementById("dashboard-board-tabs");
  const panel = document.getElementById("dashboard-board-panel");
  const status = document.getElementById("dashboard-board-status");
  const empty = document.getElementById("dashboard-board-empty");
  const dialog = document.getElementById("dashboard-board-title-dialog");
  const form = document.getElementById("dashboard-board-title-form");
  const input = document.getElementById("dashboard-board-title");
  const titleError = document.getElementById("dashboard-board-title-error");
  const deleteDialog = document.getElementById("dashboard-board-delete-dialog");
  const deleteMessage = document.getElementById("dashboard-board-delete-message");
  const deleteError = document.getElementById("dashboard-board-delete-error");
  const deleteCancel = document.getElementById("dashboard-board-delete-cancel");
  const controls = document.getElementById("dashboard-board-controls");
  const accessStatus = document.getElementById("dashboard-layout-access-status");
  const addButton = document.getElementById("dashboard-board-add");
  const cards = [...panel.children].filter(card => card.classList.contains("card"));
  let state;
  let editingId;
  let deletingId;
  let enabled = dashboardPremiumAccess.isActive();
  const normal = { cards: settings.cards.map(card => ({ ...card })), defaultVisible: true };
  const premiumRequiredMessage = "An active premium subscription is required to use boards and card ordering.";
  const loginCheckingMessage = "Checking your login. Please try again shortly.";
  function report(error, message) {
    console.error(message, error);
    status.textContent = message;
    status.hidden = false;
  }
  function validate(value) {
    if (!value || !Array.isArray(value.boards) || !value.boards.length ||
        new Set(value.boards.map(board => board?.id)).size !== value.boards.length ||
        !value.boards.some(board => board.id === value.activeId)) throw new Error("Invalid saved boards");
    for (const board of value.boards) {
      if (typeof board.id !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(board.id) ||
          typeof board.title !== "string" || !board.title.trim() || typeof board.defaultVisible !== "boolean" ||
          !Array.isArray(board.cards) || board.cards.some(card =>
            !card || typeof card.cardId !== "string" || !card.cardId || typeof card.visible !== "boolean") ||
          new Set(board.cards.map(card => card.cardId)).size !== board.cards.length ||
          !Array.isArray(board.order) || board.order.some(id => typeof id !== "string" || !id) ||
          new Set(board.order).size !== board.order.length) throw new Error("Invalid saved board layout");
    }
  }
  let firstRun = false;
  try {
    const raw = localStorage.getItem("dashboardBoards");
    if (raw === null) {
      state = { activeId: "board", boards: [{
        id: "board", title: "board", defaultVisible: true,
        cards: settings.cards.map(card => ({ cardId: card.cardId, visible: card.visible })),
        order: JSON.parse(localStorage.getItem("cardOrder") ?? "[]")
      }] };
      firstRun = true;
    } else state = JSON.parse(raw);
    validate(state);
  } catch (error) {
    firstRun = false;
    state = { activeId: "board", boards: [{
      id: "board", title: "board", defaultVisible: true, order: [],
      cards: settings.cards.filter(card => typeof card?.cardId === "string" && typeof card.visible === "boolean")
        .map(card => ({ cardId: card.cardId, visible: card.visible }))
    }] };
    report(error, "Saved boards could not be loaded. Using the original layout; changes may replace the saved boards.");
  }
  const active = () => dashboardPremiumAccess.isActive()
    ? state.boards.find(board => board.id === state.activeId) : normal;
  function requirePremium() {
    if (dashboardPremiumAccess.isActive()) return true;
    status.textContent = premiumRequiredMessage;
    status.hidden = false;
    return false;
  }
  function persist(value = state) {
    localStorage.setItem("dashboardBoards", JSON.stringify(value));
    status.hidden = true;
    status.textContent = "";
  }
  function persistOrReport() {
    try { persist(); }
    catch (error) { report(error, "Board changes could not be saved. Refreshing may lose these changes."); }
  }
  function getCards() {
    const board = active();
    const result = board.cards.map(card => ({ ...card }));
    const known = new Set(result.map(card => card.cardId));
    for (const card of cards) {
      if (!known.has(card.id)) result.push({ cardId: card.id, visible: board.defaultVisible });
    }
    return result;
  }
  function applyVisibility() {
    const visibility = new Map(getCards().map(card => [card.cardId, card.visible]));
    for (const card of cards) {
      const visible = visibility.get(card.id);
      card.classList.toggle("hide", !visible);
      const icon = document.getElementById(`menu-${card.id}`)?.querySelector(".side-menu-item-icon");
      icon?.classList.toggle("side-menu-item-selected", visible);
    }
    empty.hidden = cards.some(card => !card.classList.contains("hide"));
  }
  function activate(id) {
    if (!requirePremium()) return;
    if (id === state.activeId) return;
    state.activeId = id;
    persistOrReport();
    render();
    applyVisibility();
    document.dispatchEvent(new Event("dashboard-board-changed"));
    document.getElementById(`board-tab-${id}`).focus();
  }
  function edit(id) {
    if (!requirePremium()) return;
    editingId = id;
    input.value = state.boards.find(board => board.id === id).title;
    titleError.textContent = "";
    dialog.showModal();
    input.focus();
    input.select();
  }
  function render() {
    tabs.replaceChildren();
    controls.hidden = false;
    const premiumActive = dashboardPremiumAccess.isActive();
    const visibleBoards = premiumActive ? state.boards : [state.boards[0]];
    const selectedId = premiumActive ? state.activeId : state.boards[0].id;
    addButton.title = premiumActive ? "Add an empty board" : "Add a board with premium - Login / Your account";
    panel.removeAttribute("aria-label");
    panel.setAttribute("role", "tabpanel");
    visibleBoards.forEach((board, index) => {
      const item = document.createElement("div");
      item.className = "dashboard-board-tab-item";
      item.setAttribute("role", "presentation");
      const tab = document.createElement("button");
      tab.type = "button";
      tab.id = `board-tab-${board.id}`;
      tab.className = "dashboard-board-tab";
      tab.textContent = board.title;
      tab.title = board.title;
      tab.setAttribute("role", "tab");
      tab.setAttribute("aria-controls", panel.id);
      tab.setAttribute("aria-selected", String(board.id === selectedId));
      tab.tabIndex = board.id === selectedId ? 0 : -1;
      tab.addEventListener("click", () => {
        if (dashboardPremiumAccess.isActive()) activate(board.id);
      });
      tab.addEventListener("keydown", event => {
        if (!dashboardPremiumAccess.isActive()) return;
        let next;
        if (event.key === "ArrowRight") next = (index + 1) % state.boards.length;
        else if (event.key === "ArrowLeft") next = (index + state.boards.length - 1) % state.boards.length;
        else if (event.key === "Home") next = 0;
        else if (event.key === "End") next = state.boards.length - 1;
        else return;
        event.preventDefault();
        activate(state.boards[next].id);
      });
      item.append(tab);
      if (!premiumActive) {
        tabs.append(item);
        return;
      }
      const rename = document.createElement("button");
      rename.type = "button";
      rename.id = `board-edit-${board.id}`;
      rename.className = "dashboard-board-edit";
      rename.setAttribute("aria-label", `Rename ${board.title}`);
      rename.title = `Rename ${board.title}`;
      rename.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m15 5 4 4M4 20l4-1L20 7l-4-4L4 15z"/></svg>';
      rename.addEventListener("click", () => edit(board.id));
      item.append(rename);
      if (index > 0) {
        const remove = document.createElement("button");
        remove.type = "button";
        remove.id = `board-delete-${board.id}`;
        remove.className = "dashboard-board-delete";
        remove.setAttribute("aria-label", `Delete ${board.title}`);
        remove.title = `Delete ${board.title}`;
        remove.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m6 6 12 12M6 18 18 6"/></svg>';
        remove.addEventListener("click", () => {
          if (!requirePremium()) return;
          deletingId = board.id;
          deleteMessage.textContent = `Delete "${board.title}" and its saved layout? Other boards will not be changed.`;
          deleteError.textContent = "";
          deleteDialog.showModal();
          deleteCancel.focus();
        });
        item.append(remove);
      }
      tabs.append(item);
    });
    panel.setAttribute("aria-labelledby", `board-tab-${selectedId}`);
  }
  dashboardBoards = {
    getCards,
    revealActiveTab() {
      if (!dashboardPremiumAccess.isActive()) return;
      const item = document.getElementById(`board-tab-${state.activeId}`).parentElement.getBoundingClientRect();
      const bounds = tabs.getBoundingClientRect();
      if (item.left < bounds.left) tabs.scrollLeft += item.left - bounds.left;
      else if (item.right > bounds.right) tabs.scrollLeft += item.right - bounds.right;
    },
    setCards(value, defaultVisible) {
      if (!dashboardPremiumAccess.isActive()) {
        normal.cards = defaultVisible === true ? [] : defaultVisible === false
          ? getCards().map(card => ({ ...card, visible: false }))
          : value.map(card => ({ cardId: card.cardId, visible: card.visible }));
        try {
          const current = JSON.parse(localStorage.getItem("settings"));
          localStorage.setItem("settings", JSON.stringify({ ...current, cards: normal.cards }));
        } catch (error) {
          report(error, "Card visibility changes could not be saved. Refreshing may lose these changes.");
        }
        applyVisibility();
        return;
      }
      active().cards = value.map(card => ({ cardId: card.cardId, visible: card.visible }));
      if (typeof defaultVisible === "boolean") active().defaultVisible = defaultVisible;
      persistOrReport();
      applyVisibility();
    },
    getOrder: () => dashboardPremiumAccess.isActive() ? [...active().order] : [],
    setOrder(value) {
      if (!dashboardPremiumAccess.isActive()) throw new Error("An active premium subscription is required to reorder cards.");
      active().order = [...value];
      persist();
    }
  };
  addButton.addEventListener("click", () => {
    if (!dashboardPremiumAccess.isActive()) {
      const login = document.getElementById("verus-login-button");
      if (login.disabled) {
        status.textContent = loginCheckingMessage;
        status.hidden = false;
        return;
      }
      if (status.textContent === loginCheckingMessage) {
        status.textContent = "";
        status.hidden = true;
      }
      login.click();
      return;
    }
    const board = { id: crypto.randomUUID(), title: `board ${state.boards.length + 1}`,
      cards: [], order: [], defaultVisible: false };
    state.boards.push(board);
    activate(board.id);
  });
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (!requirePremium()) return;
    const title = input.value.trim();
    if (!title) {
      titleError.textContent = "Enter a board title.";
      return;
    }
    state.boards.find(board => board.id === editingId).title = title;
    persistOrReport();
    render();
    dialog.close();
  });
  document.getElementById("dashboard-board-title-cancel").addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => {
    (document.getElementById(`board-edit-${editingId}`) ?? addButton).focus();
    editingId = null;
  });
  document.getElementById("dashboard-board-delete-confirm").addEventListener("click", () => {
    if (!requirePremium()) return;
    const index = state.boards.findIndex(board => board.id === deletingId);
    if (index <= 0) {
      deleteError.textContent = "The first board cannot be deleted.";
      report(new Error("Invalid board deletion"), deleteError.textContent);
      return;
    }
    const changed = state.activeId === deletingId;
    const nextState = {
      ...state,
      activeId: changed ? state.boards[0].id : state.activeId,
      boards: state.boards.filter(board => board.id !== deletingId)
    };
    try { persist(nextState); }
    catch (error) {
      deleteError.textContent = "Board could not be deleted. Please try again.";
      report(error, deleteError.textContent);
      return;
    }
    state = nextState;
    render();
    if (changed) {
      applyVisibility();
      document.dispatchEvent(new Event("dashboard-board-changed"));
    }
    deleteDialog.close();
  });
  deleteCancel.addEventListener("click", () => deleteDialog.close());
  deleteDialog.addEventListener("close", () => {
    deletingId = null;
    (document.getElementById(`board-tab-${state.activeId}`) ?? addButton).focus();
  });
  if (firstRun && enabled) {
    persistOrReport();
    firstRun = false;
  }
  render();
  applyVisibility();
  dashboardPremiumAccess.subscribe(access => {
    const message = access.message === "Log in with your VerusID to use premium features." ? "" : access.message;
    accessStatus.textContent = message;
    accessStatus.hidden = access.premiumActive || !message;
    const nextEnabled = dashboardPremiumAccess.isActive();
    if (enabled === nextEnabled) return;
    enabled = nextEnabled;
    if (enabled && (status.textContent === premiumRequiredMessage || status.textContent === loginCheckingMessage)) {
      status.textContent = "";
      status.hidden = true;
    }
    if (!enabled) {
      if (dialog.open) dialog.close();
      if (deleteDialog.open) deleteDialog.close();
    } else if (firstRun) {
      state.boards[0].cards = normal.cards.map(card => ({ ...card }));
      persistOrReport();
      firstRun = false;
    }
    render();
    applyVisibility();
    document.dispatchEvent(new Event("dashboard-board-changed"));
    dashboardBoards.revealActiveTab();
  });
}
