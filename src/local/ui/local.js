// The link holds a single-use code. Remove it from the address bar, then trade
// it for a session token that stays in this tab.
(() => {
  const params = new URLSearchParams(location.hash.slice(1));
  if (params.has("launch")) {
    const page = params.get("page");
    const nonce = Array.from(crypto.getRandomValues(new Uint8Array(32)), n => n.toString(16).padStart(2, "0")).join("");
    // Kept until the token arrives, so a reload can repeat the same request.
    sessionStorage.setItem("ac-launch", JSON.stringify({ code: params.get("launch"), page: nonce }));
    sessionStorage.removeItem("ac-local");
    history.replaceState(null, "", location.pathname + (page === "approvals" ? "#approvals" : ""));
  }
  let refused;
  async function redeem() {
    const body = sessionStorage.getItem("ac-launch");
    if (!body) return;
    const response = await fetch("/api/launch", {
      method: "POST", headers: { "Content-Type": "application/json" }, body,
      redirect: "error", credentials: "omit", cache: "no-store",
    });
    if (response.ok) sessionStorage.setItem("ac-local", (await response.json()).token);
    else refused = response;
    sessionStorage.removeItem("ac-launch");
  }
  // A connection failure keeps the code for the next attempt.
  let ready = redeem();
  ready.catch(() => {});
  window.localFetch = async (path, init = {}) => {
    const dest = new URL(path, location.origin);
    if (dest.origin !== location.origin || !dest.pathname.startsWith("/api/")) {
      throw new Error("Only local requests are supported.");
    }
    try { await ready; } catch { await (ready = redeem()); }
    if (refused) return refused.clone();
    const headers = new Headers(init.headers);
    headers.set("X-AC-Local", sessionStorage.getItem("ac-local") || "");
    if (init.body) headers.set("Content-Type", "application/json");
    return fetch(dest, { ...init, headers, redirect: "error", credentials: "omit", cache: "no-store" });
  };
})();

// Only presentation preferences are shared between the two views in this tab.
(() => {
  const menu = document.getElementById("menu");
  const rail = document.getElementById("sidebar");
  const theme = document.getElementById("theme");
  const narrow = matchMedia("(max-width:860px)");
  const system = matchMedia("(prefers-color-scheme: dark)");
  function setTheme() {
    const choice = sessionStorage.getItem("ac-appearance") || (system.matches ? "dark" : "light");
    document.documentElement.dataset.theme = choice;
    theme.classList.toggle("light", choice === "light");
    theme.title = "Switch to " + (choice === "dark" ? "light" : "dark") + " mode";
    theme.setAttribute("aria-label", theme.title);
  }
  theme.onclick = () => {
    sessionStorage.setItem("ac-appearance", theme.classList.contains("light") ? "dark" : "light");
    setTheme();
  };
  setTheme();
  system.addEventListener("change", setTheme);
  function toggle(open, restore = false) {
    rail.classList.toggle("open", open);
    menu.setAttribute("aria-expanded", String(open));
    document.querySelector("main").inert = open;
    document.querySelector("header").inert = open;
    if (open) rail.querySelector("a").focus();
    else if (restore) menu.focus();
  }
  menu.onclick = () => toggle(true);
  document.getElementById("close-menu").onclick = () => toggle(false, true);
  narrow.addEventListener("change", () => toggle(false));
  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && rail.classList.contains("open")) toggle(false, true);
  });
  document.addEventListener("click", e => {
    if (!rail.classList.contains("open")) return;
    if (!rail.contains(e.target)) {
      e.preventDefault();
      e.stopPropagation();
      toggle(false, true);
    } else if (e.target.closest("a")) toggle(false);
  }, true);
  document.querySelector(".skip").onclick = event => {
    event.preventDefault();
    document.querySelector("main").focus();
  };
})();
