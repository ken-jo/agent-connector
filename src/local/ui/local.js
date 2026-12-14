// Launch material stays in this tab and is removed from the address bar before mounting.
(() => {
  const params = new URLSearchParams(location.hash.slice(1));
  if (params.has("launch")) {
    const token = params.get("launch");
    const page = params.get("page");
    history.replaceState(null, "", location.pathname + (page === "approvals" ? "#approvals" : ""));
    sessionStorage.setItem("ac-local", token);
  }
  window.localFetch = (path, init = {}) => {
    const dest = new URL(path, location.origin);
    if (dest.origin !== location.origin || !dest.pathname.startsWith("/api/")) {
      throw new Error("Only local requests are supported.");
    }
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
