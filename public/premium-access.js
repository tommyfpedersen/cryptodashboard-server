let dashboardPremiumAccess;

function initDashboardPremiumAccess() {
  const subscribers = new Set();
  let access = { premiumActive: false, expiresAt: null, message: "Checking premium access..." };
  let controller;
  let refreshTimer;
  const expiredMessage = "Your premium subscription has expired. Open your account to renew.";
  function publish() {
    for (const subscriber of subscribers) subscriber({ ...access });
  }
  function lock(message) {
    clearTimeout(refreshTimer);
    access = { premiumActive: false, expiresAt: null, message };
    publish();
  }
  async function refreshAccess() {
    controller?.abort();
    clearTimeout(refreshTimer);
    if (access.premiumActive && access.expiresAt <= Date.now()) lock(expiredMessage);
    controller = new AbortController();
    const checkingController = controller;
    const { signal } = controller;
    const timeout = setTimeout(() => {
      if (signal.aborted) return;
      checkingController.abort();
      console.error("Premium access check timed out.");
      lock(access.premiumActive && access.expiresAt <= Date.now()
        ? expiredMessage : "Premium access check timed out. Open your account to retry.");
    }, access.premiumActive ? Math.max(0, Math.min(10000, access.expiresAt - Date.now())) : 10000);
    try {
      const response = await fetch("/auth/premium-access", { credentials: "same-origin", cache: "no-store", signal });
      const result = await response.json();
      if (signal.aborted) return;
      if (response.status === 401) {
        lock("Log in with your VerusID to use premium features.");
        return;
      }
      if (!response.ok || result.success !== true) throw new Error(result.error || "Premium access unavailable.");
      const data = result.data;
      if (typeof data?.premiumActive !== "boolean" || typeof data.checkoutAvailable !== "boolean" ||
          (data.premiumActive ? !Number.isSafeInteger(data.expiresAt) : data.expiresAt !== null)) {
        throw new Error("Invalid premium access response.");
      }
      if (!data.checkoutAvailable) {
        lock("Premium features are currently unavailable.");
        return;
      }
      if (!data.premiumActive || data.expiresAt <= Date.now()) {
        lock("An active premium subscription is required. Open your account to check or buy premium.");
        return;
      }
      access = { premiumActive: true, expiresAt: data.expiresAt, message: "" };
      publish();
      refreshTimer = setTimeout(refreshAccess, Math.max(0, Math.min(60000, access.expiresAt - Date.now())));
    } catch (error) {
      if (signal.aborted) return;
      console.error("Premium access check failed:", error);
      lock(error.message || "Premium access unavailable.");
    } finally {
      clearTimeout(timeout);
    }
  }
  dashboardPremiumAccess = {
    isActive: () => access.premiumActive && access.expiresAt > Date.now(),
    subscribe(callback) {
      subscribers.add(callback);
      callback({ ...access });
      return () => subscribers.delete(callback);
    },
    lock(message) {
      controller?.abort();
      lock(message);
    },
    refresh: refreshAccess
  };
  document.addEventListener("verus-session-changed", () => {
    controller?.abort();
    lock("Checking premium access...");
    return refreshAccess();
  });
  document.addEventListener("verus-premium-changed", refreshAccess);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") return refreshAccess();
  });
  refreshAccess();
}
