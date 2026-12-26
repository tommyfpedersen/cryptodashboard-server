const SVGpower = ` <svg xmlns="http://www.w3.org/2000/svg" height="16" width="16" viewBox="0 0 512 512">
<path
    d="M288 32c0-17.7-14.3-32-32-32s-32 14.3-32 32V256c0 17.7 14.3 32 32 32s32-14.3 32-32V32zM143.5 120.6c13.6-11.3 15.4-31.5 4.1-45.1s-31.5-15.4-45.1-4.1C49.7 115.4 16 181.8 16 256c0 132.5 107.5 240 240 240s240-107.5 240-240c0-74.2-33.8-140.6-86.6-184.6c-13.6-11.3-33.8-9.4-45.1 4.1s-9.4 33.8 4.1 45.1c38.9 32.3 63.5 81 63.5 135.4c0 97.2-78.8 176-176 176s-176-78.8-176-176c0-54.4 24.7-103.1 63.5-135.4z" />
</svg>`;

function init() {
  /* load settings */
  let settings = JSON.parse(localStorage.getItem("settings"));
  let settingsObject = {
    cards: [],
    darkmode: false,
  };
  if (!settings) {
    localStorage.setItem("settings", JSON.stringify(settingsObject));
    settings = JSON.parse(localStorage.getItem("settings"));
  }

  // add settings - hide cards
  let body = document.querySelector(".body");

  if (settings) {
    settings.cards.forEach((card) => {
      if (card.visible === false) {
        let cardElm = document.querySelector("#" + card.cardId);
        if (cardElm) {
          cardElm.classList.add("hide");
        }
      }
    });
    if (settings.darkmode === true) {
      enterDarkmode();
    }
  }
  body.classList.remove("hide");

  const cacheStatus = document.querySelector("#cache-updated");
  if (cacheStatus) {
    const summary = cacheStatus.querySelector("summary");
    cacheStatus.addEventListener("click", (evt) => {
      if (!summary.contains(evt.target)) {
        cacheStatus.open = false;
      }
    });
  }

  /* verus */
  let getAddressBalanceElm = document.querySelector("#VRSC-address-balance");
  if (getAddressBalanceElm) {
    getAddressBalanceElm.addEventListener("keydown", (evt) => {
      if (evt.key === "Enter") {
        let string = encodeURIComponent(getAddressBalanceElm.value);
        var href = new URL(location.href);
        href.searchParams.set("vrscaddress", string);
        window.history.replaceState(null, null, href.toString());
        location.reload();
      }
    });
  }

  let vrscStakingElm = document.querySelector("#VRSC-staking-amount");
  if (vrscStakingElm) {
    vrscStakingElm.addEventListener("keydown", (evt) => {
      if (evt.key === "Enter") {
        let string = encodeURIComponent(vrscStakingElm.value);
        var href = new URL(location.href);
        href.searchParams.set("vrscstakingamount", string);
        window.history.replaceState(null, null, href.toString());
        location.reload();
      }
    });
  }

  let vrscMiningElm = document.querySelector("#VRSC-mining-hash");
  if (vrscMiningElm) {
    vrscMiningElm.addEventListener("keydown", (evt) => {
      if (evt.key === "Enter") {
        let string = encodeURIComponent(vrscMiningElm.value);
        var href = new URL(location.href);
        href.searchParams.set("vrscmininghash", string);
        window.history.replaceState(null, null, href.toString());
        location.reload();
      }
    });
  }

  /* verus chips */
  let getChipsAddressBalanceElm = document.querySelector(
    "#CHIPS-address-balance",
  );
  if (getChipsAddressBalanceElm) {
    getChipsAddressBalanceElm.addEventListener("keydown", (evt) => {
      if (evt.key === "Enter") {
        let string = encodeURIComponent(getChipsAddressBalanceElm.value);
        var href = new URL(location.href);
        href.searchParams.set("chipsaddress", string);
        window.history.replaceState(null, null, href.toString());
        location.reload();
      }
    });
  }

  let chipsStakingElm = document.querySelector("#CHIPS-staking-amount");
  if (chipsStakingElm) {
    chipsStakingElm.addEventListener("keydown", (evt) => {
      if (evt.key === "Enter") {
        let string = encodeURIComponent(chipsStakingElm.value);
        var href = new URL(location.href);
        href.searchParams.set("chipsstakingamount", string);
        window.history.replaceState(null, null, href.toString());
        location.reload();
      }
    });
  }

  let chipsMiningElm = document.querySelector("#CHIPS-mining-hash");
  if (chipsMiningElm) {
    chipsMiningElm.addEventListener("keydown", (evt) => {
      if (evt.key === "Enter") {
        let string = encodeURIComponent(chipsMiningElm.value);
        var href = new URL(location.href);
        href.searchParams.set("chipsmininghash", string);
        window.history.replaceState(null, null, href.toString());
        location.reload();
      }
    });
  }

  /* verus varrr */
  let getVarrrAddressBalanceElm = document.querySelector(
    "#vARRR-address-balance",
  );
  if (getVarrrAddressBalanceElm) {
    getVarrrAddressBalanceElm.addEventListener("keydown", (evt) => {
      if (evt.key === "Enter") {
        let string = encodeURIComponent(getVarrrAddressBalanceElm.value);
        var href = new URL(location.href);
        href.searchParams.set("varrraddress", string);
        window.history.replaceState(null, null, href.toString());
        location.reload();
      }
    });
  }

  let varrrStakingElm = document.querySelector("#vARRR-staking-amount");
  if (varrrStakingElm) {
    varrrStakingElm.addEventListener("keydown", (evt) => {
      if (evt.key === "Enter") {
        let string = encodeURIComponent(varrrStakingElm.value);
        var href = new URL(location.href);
        href.searchParams.set("varrrstakingamount", string);
        window.history.replaceState(null, null, href.toString());
        location.reload();
      }
    });
  }

  let varrrMiningElm = document.querySelector("#vARRR-mining-hash");
  if (varrrMiningElm) {
    varrrMiningElm.addEventListener("keydown", (evt) => {
      if (evt.key === "Enter") {
        let string = encodeURIComponent(varrrMiningElm.value);
        var href = new URL(location.href);
        href.searchParams.set("varrrmininghash", string);
        window.history.replaceState(null, null, href.toString());
        location.reload();
      }
    });
  }

  /* verus vdex */
  let getVdexAddressBalanceElm = document.querySelector(
    "#vDEX-address-balance",
  );
  if (getVdexAddressBalanceElm) {
    getVdexAddressBalanceElm.addEventListener("keydown", (evt) => {
      if (evt.key === "Enter") {
        let string = encodeURIComponent(getVdexAddressBalanceElm.value);
        var href = new URL(location.href);
        href.searchParams.set("vdexaddress", string);
        window.history.replaceState(null, null, href.toString());
        location.reload();
      }
    });
  }

  let vdexStakingElm = document.querySelector("#vDEX-staking-amount");
  if (vdexStakingElm) {
    vdexStakingElm.addEventListener("keydown", (evt) => {
      if (evt.key === "Enter") {
        let string = encodeURIComponent(vdexStakingElm.value);
        var href = new URL(location.href);
        href.searchParams.set("vdexstakingamount", string);
        window.history.replaceState(null, null, href.toString());
        location.reload();
      }
    });
  }

  let vdexMiningElm = document.querySelector("#vDEX-mining-hash");
  if (vdexMiningElm) {
    vdexMiningElm.addEventListener("keydown", (evt) => {
      if (evt.key === "Enter") {
        let string = encodeURIComponent(vdexMiningElm.value);
        var href = new URL(location.href);
        href.searchParams.set("vdexmininghash", string);
        window.history.replaceState(null, null, href.toString());
        location.reload();
      }
    });
  }

  /* threefold */
  let getThreeFoldNodesElm = document.querySelector("#get-threefold-nodes");
  if (getThreeFoldNodesElm) {
    getThreeFoldNodesElm.addEventListener("keydown", (evt) => {
      if (evt.key === "Enter") {
        let string = encodeURIComponent(getThreeFoldNodesElm.value);
        var href = new URL(location.href);
        href.searchParams.set("tfnodes", string);
        window.history.replaceState(null, null, href.toString());
        location.reload();
      }
    });
  }

  /** common */
  initCardHideButtons();
  initGraphButtons();
  initResetLocalStorage();
  initSideMenu();
  initGraphBarHints();
  initDarkmodeButton();
  initOnchainTransactionCharts();
  initBlockCopyButtons();
  initTransactionAddressToggles();
  initActivityListToggles();
  initPbaasAddressBalance();
}

function initPbaasAddressBalance() {
  const form = document.querySelector("#pbaas-address-balance-form");
  if (!form) return;
  const input = form.querySelector("input");
  const button = form.querySelector("button");
  const status = document.querySelector("#pbaas-address-balance-status");
  const results = document.querySelector("#pbaas-address-balance-results");
  const hint = document.querySelector("#pbaas-address-balance-hint");
  const content = document.querySelector("#pbaas-address-balance-content");
  const lockView = document.querySelector("#pbaas-address-balance-lock");
  const accessStatus = document.querySelector("#pbaas-address-balance-access-status");
  const accountButton = document.querySelector("#pbaas-address-balance-account");
  let controller;
  let accessController;
  let refreshTimer;
  let premiumActive = false;
  let expiresAt = null;
  function lock(message) {
    premiumActive = false;
    clearTimeout(refreshTimer);
    controller?.abort();
    content.hidden = true;
    lockView.hidden = false;
    input.disabled = true;
    button.disabled = true;
    results.replaceChildren();
    results.setAttribute("aria-busy", "false");
    status.textContent = "";
    hint.hidden = false;
    accessStatus.textContent = message;
  }
  async function refreshAccess() {
    accessController?.abort();
    accessController = new AbortController();
    const checkingController = accessController;
    const { signal } = accessController;
    const timeout = setTimeout(() => {
      if (signal.aborted) return;
      checkingController.abort();
      console.error("PBaaS premium access check timed out.");
      lock(premiumActive && expiresAt <= Date.now()
        ? "Your premium subscription has expired. Open your account to renew."
        : "Premium access check timed out. Open your account to retry.");
    }, premiumActive ? Math.max(0, Math.min(10000, expiresAt - Date.now())) : 10000);
    try {
      const response = await fetch("/auth/premium-access", { credentials: "same-origin", cache: "no-store", signal });
      const result = await response.json();
      if (signal.aborted) return;
      if (response.status === 401) {
        lock("Log in with your VerusID to use this premium tool.");
        return;
      }
      if (!response.ok || result.success !== true) throw new Error(result.error || "Premium access unavailable.");
      const data = result.data;
      if (typeof data?.premiumActive !== "boolean" || typeof data.checkoutAvailable !== "boolean" ||
          (data.premiumActive ? !Number.isSafeInteger(data.expiresAt) : data.expiresAt !== null)) {
        throw new Error("Invalid premium access response.");
      }
      if (!data.checkoutAvailable) {
        lock("Premium tools are currently unavailable.");
        return;
      }
      if (!data.premiumActive || data.expiresAt <= Date.now()) {
        lock("An active premium subscription is required. Open your account to check or buy premium.");
        return;
      }
      if (!premiumActive) button.disabled = false;
      premiumActive = true;
      expiresAt = data.expiresAt;
      input.disabled = false;
      content.hidden = false;
      lockView.hidden = true;
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => {
        if (expiresAt <= Date.now()) lock("Your premium subscription has expired. Open your account to renew.");
        refreshAccess();
      }, Math.max(0, Math.min(60000, expiresAt - Date.now())));
    } catch (error) {
      if (signal.aborted) return;
      console.error("PBaaS premium access check failed:", error);
      lock(error.message || "Premium access unavailable.");
    } finally {
      clearTimeout(timeout);
    }
  }
  accountButton.addEventListener("click", () => document.querySelector("#verus-login-button").click());
  document.addEventListener("verus-session-changed", () => {
    lock("Checking premium access...");
    input.value = "";
    refreshAccess();
  });
  document.addEventListener("verus-premium-changed", refreshAccess);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") refreshAccess();
  });
  lock("Checking premium access...");
  refreshAccess();
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!premiumActive || expiresAt <= Date.now()) {
      lock("An active premium subscription is required. Open your account to check or buy premium.");
      return;
    }
    controller?.abort();
    controller = new AbortController();
    const { signal } = controller;
    results.replaceChildren();
    results.setAttribute("aria-busy", "false");
    const address = input.value.trim();
    if (!address) {
      status.textContent = "Enter an address or VerusID.";
      button.disabled = false;
      return;
    }
    hint.hidden = true;
    status.textContent = "Searching all configured chains...";
    button.disabled = true;
    results.setAttribute("aria-busy", "true");
    try {
      const response = await fetch(`/pbaas-address-balance?address=${encodeURIComponent(address)}`, {
        credentials: "same-origin",
        cache: "no-store",
        signal,
      });
      const result = await response.json();
      if (signal.aborted) return;
      if (response.status === 401 || response.status === 403 || result.success === false) {
        lock(result.error || "Premium access unavailable.");
        return;
      }
      if (!response.ok) throw new Error(result.error || "Unable to load PBaaS address balances.");
      if (typeof result.html !== "string") throw new Error("Invalid PBaaS address balance response.");
      const template = document.createElement("template");
      template.innerHTML = result.html;
      results.replaceChildren(template.content);
      status.textContent = "";
    } catch (error) {
      if (signal.aborted) return;
      console.error("PBaaS address balance search failed:", error);
      status.textContent = error.message || "Unable to load PBaaS address balances.";
    } finally {
      if (!signal.aborted) {
        button.disabled = false;
        results.setAttribute("aria-busy", "false");
      }
    }
  });
}

function initOnchainTransactionCharts() {
  document.querySelectorAll(".onchain-transactions-chart").forEach((canvas) => {
    new Chart(canvas.getContext("2d"), {
      type: "bar",
      data: {
        labels: canvas.dataset.labels.split(","),
        datasets: [
          {
            label: "Transactions",
            data: canvas.dataset.counts
              .split(",")
              .map((value) => (value === "null" ? null : Number(value))),
            backgroundColor: "#444",
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          y: { beginAtZero: true, ticks: { precision: 0 } },
          x: { ticks: { maxTicksLimit: 7 } },
        },
      },
    });
  });
}

function initActivityListToggles() {
  document.querySelectorAll("[data-activity-type]").forEach((card) => {
    const rowSelector = ".transaction-list-row, .block-list-row";
    const rows = Array.from(card.querySelectorAll(rowSelector));
    let total = Number(card.dataset.activityTotal);
    if (!Number.isInteger(total) || total <= rows.length) return;

    const moreButton = document.createElement("button");
    moreButton.type = "button";
    moreButton.className = "activity-list-toggle";
    const lessButton = document.createElement("button");
    lessButton.type = "button";
    lessButton.className = "activity-list-toggle";
    lessButton.textContent = "Show less";
    const status = document.createElement("span");
    status.className = "activity-list-status";
    status.setAttribute("role", "status");
    let visibleCount = 10;
    const update = () => {
      rows.forEach((row, index) => {
        row.hidden = index >= visibleCount;
      });
      const remaining = total - visibleCount;
      moreButton.hidden = remaining === 0;
      moreButton.textContent = `Show ${Math.min(10, remaining)} more`;
      lessButton.hidden = visibleCount === 10;
    };
    moreButton.addEventListener("click", async () => {
      status.textContent = "";
      if (visibleCount < rows.length) {
        visibleCount = Math.min(visibleCount + 10, rows.length);
        update();
        return;
      }
      moreButton.disabled = true;
      lessButton.disabled = true;
      status.textContent = "Loading...";
      try {
        const after = rows[rows.length - 1]?.dataset.activityId;
        if (!after)
          throw new Error(
            "Activity identifier unavailable. Reload the page to continue.",
          );
        const url = `/activity/${encodeURIComponent(card.dataset.activityNetwork)}/${encodeURIComponent(card.dataset.activityType)}?after=${encodeURIComponent(after)}`;
        const response = await fetch(url);
        const result = await response.json();
        if (!response.ok)
          throw new Error(result.error || "Unable to load activity.");
        if (
          typeof result.html !== "string" ||
          !Number.isInteger(result.remaining) ||
          result.remaining < 0
        ) {
          throw new Error("Invalid activity response.");
        }
        const template = document.createElement("template");
        template.innerHTML = result.html;
        const newRows = Array.from(
          template.content.querySelectorAll(rowSelector),
        );
        if (newRows.length === 0 && result.remaining > 0)
          throw new Error("Invalid activity response.");
        const fragment = document.createDocumentFragment();
        newRows.forEach((row) => fragment.appendChild(row));
        initBlockCopyButtons(fragment);
        initTransactionAddressToggles(fragment);
        controls.before(fragment);
        rows.push(...newRows);
        visibleCount = rows.length;
        total = rows.length + result.remaining;
        status.textContent = "";
        update();
      } catch (error) {
        console.error("Failed to load more activity:", error);
        status.textContent = error.message || "Unable to load activity.";
      } finally {
        moreButton.disabled = false;
        lessButton.disabled = false;
      }
    });
    lessButton.addEventListener("click", () => {
      visibleCount = 10;
      status.textContent = "";
      update();
    });
    update();
    const controls = document.createElement("div");
    controls.className = "activity-list-controls";
    controls.appendChild(moreButton);
    controls.appendChild(lessButton);
    controls.appendChild(status);
    card.querySelector(".card-content").appendChild(controls);
  });
}

function initTransactionAddressToggles(root = document) {
  root
    .querySelectorAll(".transaction-from-addresses, .transaction-to-addresses")
    .forEach((column) => {
      const addresses = Array.from(
        column.querySelectorAll(".transaction-address"),
      );
      const extraAddresses = addresses.slice(3);
      if (extraAddresses.length === 0) return;

      const button = document.createElement("button");
      button.type = "button";
      button.className = "transaction-address-toggle";
      let expanded = false;
      const update = () => {
        extraAddresses.forEach((address) => {
          address.hidden = !expanded;
        });
        button.textContent = expanded
          ? "Show less"
          : `Show ${extraAddresses.length} more`;
        button.setAttribute("aria-expanded", String(expanded));
      };
      button.addEventListener("click", () => {
        expanded = !expanded;
        update();
      });
      update();
      column.appendChild(button);
    });
}

function initBlockCopyButtons(root = document) {
  root.querySelectorAll(".block-copy-button").forEach((button) => {
    button.addEventListener("click", async () => {
      const status = button.parentElement.querySelector(".block-copy-status");
      const label = button.dataset.copyLabel || "block hash";
      const copiedMessage = label.endsWith("address")
        ? "Address copied"
        : "Hash copied";
      button.disabled = true;
      button.classList.remove("copied");
      button.title = `Copy ${label}`;
      button.setAttribute("aria-label", `Copy ${label}`);
      status.textContent = "";
      try {
        if (!navigator.clipboard?.writeText) {
          throw new Error("Clipboard access requires HTTPS or localhost.");
        }
        await navigator.clipboard.writeText(button.dataset.hash);
        button.classList.add("copied");
        button.title = copiedMessage;
        button.setAttribute("aria-label", copiedMessage);
        status.textContent = copiedMessage;
      } catch (error) {
        console.error(`Failed to copy ${label}:`, error);
        status.textContent = `Failed to copy ${label}`;
        alert(
          `Unable to copy the ${label}. Use HTTPS or localhost and allow clipboard access, then try again.`,
        );
      } finally {
        button.disabled = false;
      }
    });
  });
}

function initDarkmodeButton() {
  let darkmodeButtonElement = document.querySelector("#dark-mode");
  darkmodeButtonElement.addEventListener("click", (evt) => {
    let settings = JSON.parse(localStorage.getItem("settings"));

    if (settings.darkmode === true) {
      enterLightmode();
    } else {
      enterDarkmode();
    }

    settings.darkmode = !settings.darkmode;
    localStorage.setItem("settings", JSON.stringify(settings));
  });
}
function enterDarkmode() {
  let backgroundColor = "#444";
  let darkerBaggrundColor = "#111";
  let color = "rgb(246, 246, 246)";

  document.body.style.backgroundColor = backgroundColor;
  document.body.style.color = color;
  document.querySelector(".side-menu").style.backgroundColor =
    darkerBaggrundColor;
  document.querySelector(".side-menu").style.color = color;

  document.querySelector("#cache-updated").style.color = backgroundColor;

  let cards = document.querySelectorAll(".card");
  cards.forEach((card) => {
    card.style.backgroundColor = darkerBaggrundColor;
  });

  let graphButtons = document.querySelectorAll(".button-deselected");
  graphButtons.forEach((label) => {
    label.style.color = color;
  });

  let aElements = document.querySelectorAll("a");
  aElements.forEach((a) => {
    a.style.color = color;
  });

  document
    .querySelector(".light-mode-icon")
    .classList.replace("light-mode-icon", "dark-mode-icon");
}
function enterLightmode() {
  console.log("lightmode");

  let backgroundColor = "rgb(246, 246, 246)";
  let darkerBaggrundColor = "#fff";
  let color = "#444";

  document.body.style.backgroundColor = backgroundColor;
  document.body.style.color = color;
  document.querySelector(".side-menu").style.backgroundColor =
    darkerBaggrundColor;
  document.querySelector(".side-menu").style.color = color;

  document.querySelector("#cache-updated").style.color = color;

  let cards = document.querySelectorAll(".card");
  cards.forEach((card) => {
    card.style.backgroundColor = darkerBaggrundColor;
  });

  let graphButtons = document.querySelectorAll(".button-deselected");
  graphButtons.forEach((label) => {
    label.style.color = color;
  });

  let aElements = document.querySelectorAll("a");
  aElements.forEach((a) => {
    a.style.color = color;
  });

  document
    .querySelector(".dark-mode-icon")
    .classList.replace("dark-mode-icon", "light-mode-icon");
}

function replaceUrlParam(url, paramName, paramValue) {
  if (paramValue == null) {
    paramValue = "";
  }
  var pattern = new RegExp("\\b(" + paramName + "=).*?(&|#|$)");
  if (url.search(pattern) >= 0) {
    return url.replace(pattern, "$1" + paramValue + "$2");
  }
  url = url.replace(/[?#]$/, "");
  return (
    url + (url.indexOf("?") > 0 ? "&" : "?") + paramName + "=" + paramValue
  );
}

function initCardHideButtons() {
  let getAllCardHideButtonElements = document.querySelectorAll(".hide-button");
  getAllCardHideButtonElements.forEach((buttonElm) => {
    buttonElm.addEventListener("click", (evt) => {
      let parentElement = evt.target.parentElement;
      let cardId = parentElement.id;

      let settingsObj = JSON.parse(localStorage.getItem("settings"));
      let cardsArray = settingsObj.cards;
      let currentCardIndex = cardsArray.findIndex(
        (item) => item.cardId === cardId,
      );

      // create and add card in card settings array if not exist
      if (currentCardIndex === -1) {
        let newCard = {
          cardId: cardId,
          visible: false,
        };
        cardsArray.push(newCard);
        currentCardIndex = cardsArray.findIndex(
          (item) => item.cardId === cardId,
        );
      }

      // turn off card and menu item
      cardsArray[currentCardIndex].visible = false;
      parentElement.classList.add("hide");
      let menuItemElm = document.querySelector("#menu-" + cardId);
      let menuItemIconElm = menuItemElm.querySelector(".side-menu-item-icon");
      menuItemIconElm.classList.remove("side-menu-item-selected");

      // update local storage
      localStorage.setItem("settings", JSON.stringify(settingsObj));
    });
  });
}

function initGraphBarHints() {
  let getAllGraphBarElements = document.querySelectorAll(".graph-bar");
  let hintElm = document.querySelector("#hint");

  getAllGraphBarElements.forEach((elm) => {
    elm.addEventListener("mouseover", (evt) => {
      let xPos = evt.clientX;
      let yPos = evt.clientY - 50;
      let label = evt.target.getAttribute("data-label");
      let volume = evt.target.getAttribute("data-volume");
      hintElm.innerHTML = `${volume}</br> ${label} `;
      hintElm.style.left = xPos + "px";
      hintElm.style.top = yPos + "px";
      // hintElm.style.zindex = 20000;
      hintElm.classList.replace("hide", "show");
    });
    elm.addEventListener("mouseout", (evt) => {
      hintElm.classList.replace("show", "hide");
      hintElm.innerHTML = "";
    });
  });
}

function initGraphButtons() {
  let getAllGraphContainerElements =
    document.querySelectorAll(".graph-container");
  getAllGraphContainerElements.forEach((graphContainerElm) => {
    let getAllGraphGroupElements =
      graphContainerElm.querySelectorAll(".graph-group");
    let getAllGraphButtonsElements =
      graphContainerElm.querySelectorAll(".graph-button");
    getAllGraphButtonsElements.forEach((buttonElm, buttonIndex) => {
      buttonElm.addEventListener("click", (evt) => {
        getAllGraphButtonsElements.forEach((element) => {
          element.classList.remove("button-selected");
          element.classList.add("button-deselected");
        });
        getAllGraphGroupElements.forEach((element, groupIndex) => {
          if (groupIndex === buttonIndex) {
            element.classList.add("show");
            element.classList.remove("hide");
          } else {
            element.classList.remove("show");
            element.classList.add("hide");
          }
        });
        evt.target.classList.replace("button-deselected", "button-selected");
      });
    });
  });
}

function initResetLocalStorage() {
  let getResetCardsElement = document.querySelector("#reset-cards");
  getResetCardsElement.addEventListener("click", (evt) => {
    console.log("clear");
    localStorage.clear();
    location.reload();
  });
}

function initSideMenu() {
  // build from project labels and cards
  let sectionElement = document.querySelectorAll(".section");
  let sideMenuElement = document.querySelector(".side-menu");

  // burger menu
  let sideMenuIcon = document.querySelector(".side-menu-icon");
  sideMenuIcon.addEventListener("click", (evt) => {
    if (sideMenuElement.classList.contains("side-menu")) {
      sideMenuElement.classList.replace("side-menu", "side-menu-open");
    } else {
      sideMenuElement.classList.replace("side-menu-open", "side-menu");
    }
  });

  // controls
  let settings = JSON.parse(localStorage.getItem("settings"));
  let onButton = document.createElement("div");
  let offButton = document.createElement("div");

  onButton.innerHTML = "ON";
  offButton.innerHTML = "OFF";
  onButton.classList.add("on");
  offButton.classList.add("off");

  offButton.addEventListener("click", (evt) => {
    // turn all off
    settings.cards = [];
    let sideMenuItemsElmArray = document.querySelectorAll(".side-menu-item");

    sideMenuItemsElmArray.forEach((elm) => {
      let cleanId = elm.id.replace("menu-", "");

      let newCard = {
        cardId: cleanId,
        visible: false,
      };
      settings.cards.push(newCard);
    });

    localStorage.setItem("settings", JSON.stringify(settings));
    let menuItemIconElms = document.querySelectorAll(".side-menu-item-icon");
    let cardElms = document.querySelectorAll(".card");
    menuItemIconElms.forEach((elm) => {
      elm.classList.remove("side-menu-item-selected");
    });
    cardElms.forEach((elm) => {
      elm.classList.add("hide");
    });
  });

  onButton.addEventListener("click", (evt) => {
    // turn all on
    // remove all cards
    settings.cards = [];

    // update local storage
    localStorage.setItem("settings", JSON.stringify(settings));
    let menuItemIconElms = document.querySelectorAll(".side-menu-item-icon");
    let cardElms = document.querySelectorAll(".card");
    menuItemIconElms.forEach((elm) => {
      elm.classList.add("side-menu-item-selected");
    });
    cardElms.forEach((elm) => {
      elm.classList.remove("hide");
    });
  });

  sideMenuElement.append(onButton);
  sideMenuElement.append(offButton);

  sectionElement.forEach((section) => {
    let children = [...section.children];

    let sideMenuGroupELm = document.createElement("div");
    let sideMenuTitleElm = document.createElement("div");
    let sideMenuItemArray = [];
    let counter = 0;

    children.forEach((elm, index) => {
      //&& sideMenuGroupFilling === false
      if (elm.classList.contains("project")) {
        // attach
        if (counter > 0) {
          sideMenuGroupELm.append(sideMenuTitleElm);
          sideMenuElement.append(sideMenuGroupELm);

          sideMenuItemArray.forEach((menuItem) => {
            sideMenuGroupELm.append(menuItem);
          });

          // reset
          sideMenuItemArray.length = [];
          counter = 0;
        }

        // create
        sideMenuGroupELm = document.createElement("div");
        sideMenuGroupELm.classList.add("side-menu-group");
        sideMenuTitleElm = document.createElement("div");
        sideMenuTitleElm.classList.add("side-menu-title");

        // img, text or svg
        if (elm.getAttribute("data-image") !== null) {
          let imageElm = document.createElement("img");
          let textElm = document.createElement("span");
          textElm.innerHTML = elm.id;
          imageElm.src = elm.getAttribute("data-image");
          imageElm.width = "16";
          imageElm.height = "16";
          sideMenuTitleElm.append(imageElm);
          sideMenuTitleElm.append(textElm);
        } else if (elm.getAttribute("data-text") !== null) {
          let textElm = document.createElement("span");
          textElm.innerHTML = elm.getAttribute("data-text");
          sideMenuTitleElm.append(textElm);
        } else {
          let svgElm = elm.querySelector("svg");
          sideMenuTitleElm.append(svgElm);
        }

        counter = counter + 1;
      }

      if (elm.classList.contains("card")) {
        // get data from card
        let title = elm.querySelector(".card-title").innerHTML;
        let id = elm.id;

        let sideMenuItem = document.createElement("div");
        sideMenuItem.id = "menu-" + id;
        sideMenuItem.classList.add("side-menu-item");

        let sideMenuItemIcon = document.createElement("div");
        sideMenuItemIcon.classList.add("side-menu-item-icon");
        sideMenuItemIcon.innerHTML = SVGpower;

        sideMenuItem.addEventListener("click", (evt) => {
          // card
          let cardId = sideMenuItem.id.replace("menu-", "");
          let cardElm = document.querySelector("#" + cardId);
          let settings = JSON.parse(localStorage.getItem("settings"));
          let cardsArray = settings.cards;
          let currentCardIndex = cardsArray.findIndex(
            (item) => item.cardId === cardId,
          );

          // create and add card in card settings array if not exist
          if (currentCardIndex === -1) {
            let newCard = {
              cardId: cardId,
              visible: false,
            };
            cardsArray.push(newCard);
            currentCardIndex = cardsArray.findIndex(
              (item) => item.cardId === cardId,
            );
          }

          // on off
          if (sideMenuItemIcon.classList.contains("side-menu-item-selected")) {
            // remove
            sideMenuItemIcon.classList.remove("side-menu-item-selected");
            cardElm.classList.add("hide");
            cardsArray[currentCardIndex].visible = false;
          } else {
            // add
            sideMenuItemIcon.classList.add("side-menu-item-selected");
            cardElm.classList.remove("hide");
            cardsArray[currentCardIndex].visible = true;
          }
          // update local storage
          localStorage.setItem("settings", JSON.stringify(settings));
        });
        // sync with local storage
        if (!elm.classList.contains("hide")) {
          sideMenuItemIcon.classList.add("side-menu-item-selected");
        }
        let sideMenuItemTitle = document.createElement("div");
        sideMenuItemTitle.classList.add("side-menu-item-title");
        sideMenuItemTitle.innerHTML = title;

        sideMenuItem.append(sideMenuItemTitle);
        sideMenuItem.append(sideMenuItemIcon);
        sideMenuItemArray.push(sideMenuItem);
      }

      if (children.length - 1 === index) {
        sideMenuGroupELm.append(sideMenuTitleElm);
        sideMenuElement.append(sideMenuGroupELm);

        sideMenuItemArray.forEach((menuItem) => {
          sideMenuGroupELm.append(menuItem);
        });

        // reset
        sideMenuItemArray.length = [];
        counter = 0;
      }
    });
  });
}
