// Local-only UI. The launch token is consumed by /local.js. Only the dedicated
// password input and its local save request handle the value. No model-facing
// controls, URL parameters, form names, or persistent browser storage for keys.
"use strict";

const $ = id => document.getElementById(id);
const dialog = $("modal");
const fields = $("fields");
const submit = $("submit");
const editor = $("editor");
const search = $("search");
const sort = $("sort");
const views = {
  keys: ["Credentials", "Store credentials on this computer and choose which programs can use them."],
  authenticator: ["Authenticator", "Generate verification codes on this device. Agents see only an alias."],
  approvals: ["Approvals", "Review requests to save or use a credential."],
  activity: ["Activity", "Review local key changes, your decisions and what agents used."],
};
const services = { totp: "Authenticator", generic: "Any service", "brave-search": "Brave Search" };
const backends = {
  keychain: "macOS Keychain",
  "secret-service": "Linux Secret Service",
  "credential-manager": "Windows Credential Manager",
};
const errors = new Map(Object.entries({
  "verification-cancelled": "Device verification was cancelled.",
  "invalid-authenticator": "Check the Base32 setup key or TOTP QR code. Choose an alias that contains no secret.",
  "display-expired": "The private display expired. Verify again to show a new code.",
  "tools-required": "Install Apple Command Line Tools with xcode-select --install in Terminal, then retry.",
  "build-failed": "The local Mac authentication app could not be built or verified. Run Vault doctor to check the setup.",
  "verification-unavailable": "Device verification did not finish. Check your sign-in settings and try again.",
  "vault-locked": "Unlock Vault and try again.",
  "invalid-api": "Check the API address and how the key is sent. Use an HTTPS address without credentials, a query or a fragment.",
  "invalid-credential": "Check the connection fields and credential format. Use a bare host or a sign-in URL without embedded credentials, query or fragment.",
  "invalid-details": "Check the date and labels. Separate tags and scopes with commas. Spaces within labels are not supported.",
  "invalid-input": "Check the alias and service, then try again.",
  "invalid-programs": "Use program names without paths or arguments, separated by commas. Up to 12.",
  "access-changed": "Access has changed. Start a new request.",
  "not-available": "This key has changed. Start a new request.",
  "invalid-item": "Enter a short, unique alias and choose a service.",
  "invalid-value": "Use a nonempty, single-line key. Keep the key out of its alias, labels and API address.",
  "duplicate-alias": "This alias already exists. Choose a different name or replace the existing key.",
  "backend-unavailable": "Unlock the system key store, then refresh the vault.",
  "invalid-storage": "Local Vault metadata is unavailable. Check the storage location.",
  "request-expired": "This request has expired. Ask the agent to send another request.",
  "invalid-request": "The request is no longer available. Refresh the vault.",
  "not-found": "This item is no longer available. Refresh the vault.",
  "busy": "Another change is in progress. Please try again.",
  "store-failed": "The system key store could not complete the change. Refresh to check its status.",
  "invalid-caller": "Open Agent Vault from the requesting MCP session.",
  "invalid-session": "This window has no active session. Reopen Vault from the app or your agent.",
  "invalid-launch": "This private link has expired. Reopen Vault from the app or your agent.",
  "launch-reused": "This private link was opened more than once, so its session has ended. Reopen Vault from the app or your agent. If you opened it only once, another program on this computer may have read the link.",
  "replaced": "Vault continued in a newer tab. You can close this one.",
}));

let state;
let revision = 0;
let busy = false;
let loading = false;
let flashTimer;
let dialogAction;
let pendingId;
let previousView = "";
let activityItem;
let suspended = false;
let lockError = "";
// A closed Vault and an ended session never accept this window again. A new
// process has another address and token.
let ended = false;
let retrying = false;
let attempts = 0;
const endings = new Set(["invalid-session", "invalid-launch", "launch-reused", "replaced"]);

function node(tag, text, className) {
  const el = document.createElement(tag);
  if (text != null) el.textContent = text;
  if (className) el.className = className;
  return el;
}
function group(className, ...children) {
  const div = node("div", null, className);
  div.append(...children);
  return div;
}
function button(label, callback, className) {
  const el = node("button", label, className);
  el.type = "button";
  el.onclick = callback;
  return el;
}
function icon(tab) {
  const image = document.querySelector('nav a[href="#' + tab + '"] svg').cloneNode(true);
  return group("glyph", image);
}
function pairs(values) {
  const dl = node("dl");
  for (const [key, value] of Object.entries(values)) {
    dl.append(node("dt", key), node("dd", value));
  }
  return dl;
}
function date(time) {
  return new Date(time).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}
function storage() {
  return backends[state.status.backend] || "System key store";
}
function notify(message) {
  clearTimeout(flashTimer);
  $("notice").textContent = message;
  $("notice").hidden = false;
  flashTimer = setTimeout(() => { $("notice").hidden = true; }, 5400);
}
function tab() {
  return ["#authenticator", "#approvals", "#activity"].includes(location.hash) ? location.hash.slice(1) : "keys";
}
function empty(name, heading, detail) {
  return group("empty", icon(name), node("h2", heading), node("p", detail));
}
function identity(title, service) {
  return group("line identity", icon(service === "totp" ? "authenticator" : "keys"),
    group("", node("h3", title), node("small", services[service])));
}
function renderKeys() {
  const auth = tab() === "authenticator";
  const items = state.items.filter(item => (item.provider === "totp") === auth);
  if (auth && !state.protection.method) return [empty("authenticator", "Device verification required", "Use macOS or Windows Hello to register and show codes.")];
  const term = search.value.normalize("NFKC").trim().toLowerCase();
  const filtered = items.filter(item => {
    return [item.alias, item.provider, services[item.provider], kinds[item.details?.kind || "api-key"], item.details?.kind || "", item.api?.url || "", ...item.programs || [], ...item.details?.tags || [], ...item.details?.scopes || []].some(v => v.normalize("NFKC").toLowerCase().includes(term));
  });
  filtered.sort((a, b) => {
    if (sort.value === "expiry") return (a.details?.expiresOn || "~").localeCompare(b.details?.expiresOn || "~");
    if (sort.value === "recent") return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
    if (sort.value === "service" && a.provider !== b.provider) return services[a.provider].localeCompare(services[b.provider]);
    return a.alias.localeCompare(b.alias);
  });
  const soon = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
  const due = filtered.filter(item => item.details?.expiresOn && item.details.expiresOn <= soon).length;
  $("results").textContent = filtered.length + " of " + items.length + (auth ? " accounts" : " credentials") +
    (due ? " · " + due + " expired or due within 7 days" : "");
  if (!items.length) {
    if (auth) return [empty("authenticator", "Add your first account", "Choose Add account to import a QR image or enter a setup key. Your device verifies you before showing a code.")];
    return [empty("keys", "Keep your first credential here",
      "Use Add credential for an API key, SSH login, account or database. Agents can find the alias, never the secret.")];
  }
  if (!filtered.length) {
    if (auth) return [empty("authenticator", "No matching accounts", "Try another alias.")];
    return [empty("keys", "No matching credentials", "Try another alias or service.")];
  }
  return filtered.map(item => {
    const manageKey = button("Manage", () => manage(item));
    manageKey.setAttribute("aria-label", "Manage " + item.alias);
    const info = identity(item.alias, item.provider);
    const details = item.details;
    if (item.api) info.lastChild.append(node("small", "Sends to " + item.api.url.slice(8)));
    if (state.reads?.includes(item.id)) info.lastChild.append(node("small", "GET allowed for this session"));
    if (details) {
      const labels = [kinds[details.kind], ...details.tags];
      info.lastChild.append(node("small", labels.join(" · ")));
      if (details.expiresOn) {
        const blocked = details.expiresOn <= new Date().toISOString().slice(0, 10);
        info.lastChild.append(node("small", (blocked ? "Expired · " : "Expires · ") + details.expiresOn + " UTC", blocked ? "warn" : ""));
      }
    }
    const controls = group("cluster", manageKey);
    if (auth) controls.prepend(button("Show code", () => reviewCode(item), "primary"));
    return group("item", info,
      auth ? group("", node("small", "Codes stay on this device")) : group("", node("small", "Only for"), node("span", onlyFor(item)),
        ...(state.open?.[item.id] ? [node("small", state.open[item.id] === "session" ? "Open for this session" : state.protection.method ? "Open until lock" : "Open for this session")] : [])),
      group("when", node("small", "Updated"), node("span", date(item.updatedAt))),
      controls);
  });
}
const onlyFor = item => item.programs?.join(", ") || "Any program";
function deadline(req) {
  const label = node("span", "", "deadline");
  label.dataset.until = String(req.expiresAt);
  label.title = date(req.expiresAt);
  return label;
}
// The footer casts a shadow while content is hidden below it.
function hint() {
  editor.classList.toggle("more", fields.scrollTop + fields.clientHeight < fields.scrollHeight - 2);
}
fields.onscroll = hint;
/** Nothing in the dialog can confirm any more. */
function block() {
  submit.disabled = true;
  for (const control of $("extra").children) control.disabled = true;
}
function tick() {
  hint();
  if (!$("locked").hidden) tickWaiting();
  if (firstDisplay && Date.now() >= firstDisplay.until) forgetUnlock();
  if (display) tickDisplay();
  if (state?.protection?.expiresAt) {
    const left = Math.ceil((state.protection.expiresAt - Date.now()) / 1000);
    if (left <= 0) {
      // Ignore earlier responses still in transit when the countdown expires.
      revision++;
      showLock(state);
      return;
    }
    $("interval").textContent = "Locks in " + Math.floor(left / 60) + ":" + String(left % 60).padStart(2, "0");
    $("interval").classList.toggle("warn", left <= 60);
  }
  for (const label of document.querySelectorAll(".deadline")) {
    const seconds = Math.max(0, Math.ceil((Number(label.dataset.until) - Date.now()) / 1000));
    label.textContent = seconds ? "Expires in " + Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0") : "Expired";
    label.classList.toggle("warn", seconds < 60);
    if (!seconds && dialog.contains(label)) block();
  }
}
function renderRequests() {
  if (!state.requests.length) {
    return [empty("approvals", "No requests waiting",
      state.caller ? "Requests from this MCP session appear here." : "This window manages credentials and activity. Each agent session has its own inbox.")];
  }
  return state.requests.map(req => {
    const save = req.kind === "save";
    return group("item request",
      group("", node("h3", (req.run ? "Use" : req.program ? "Let " + req.program + " use" : save ? "Add " + (kinds[req.prefill?.kind] || "credential") : req.kind === "authentication" ? "Show verification code" : (req.http && req.http.method + " request") || req.operation?.label || "Web search") + " · " + req.alias),
        node("small", (req.run ? req.run.program : services[req.provider] || "Unavailable") + " · " + req.caller)), deadline(req),
      button("Review", () => review(req)));
  });
}
function renderActivity() {
  $("results").textContent = "";
  if (!state.activity.length) {
    return [empty("activity", "No activity yet", "Credential changes, approvals and usage will appear here.")];
  }
  const aliases = new Map(state.items.map(item => [item.id, item.alias]));
  const labels = {
    "code-shown": "Verification code shown", updated: "Details changed", created: "Credential added", rotated: "Credential replaced", deleted: "Credential deleted",
    "shared-once": "Alias shared once", granted: "Allowed for a session", revoked: "Session access ended", approved: "Approved once",
    denied: "Request denied", expired: "Request expired", success: "Action completed", failed: "Action failed",
  };
  // Work that ran without its own review.
  const sessionLabels = { approved: "GET allowed for session", success: "Completed under session allowance",
    failed: "Failed under session allowance", revoked: "Session GET stopped", expired: "Session GET not used" };
  const term = search.value.trim().toLowerCase();
  const rows = [];
  for (const entry of state.activity) {
    if (activityItem && activityItem.id !== entry.id) continue;
    const label = (entry.via && sessionLabels[entry.action]) || labels[entry.action] || entry.action;
    const alias = aliases.get(entry.id) || (entry.id ? "Removed credential" : "Request");
    if (![label, alias, entry.caller, entry.detail || ""].some(v => v.toLowerCase().includes(term))) continue;
    rows.push(group("item activity",
      group("identity", node("h3", label), node("small", alias), ...(entry.detail ? [node("small", entry.detail, "detail")] : [])),
      node("div", entry.caller, "who"), node("small", date(entry.at), "when")));
  }
  $("results").textContent = rows.length + " of " + state.activity.length + " events";
  return rows.length ? rows : [empty("activity", "No matching events", "Try another search.")];
}
function render() {
  if (!state) return;
  const name = tab();
  if (name !== previousView) {
    search.value = "";
    if (name !== "activity") activityItem = undefined;
  }
  document.title = views[name][0] + " · Agent Vault";
  $("view-title").textContent = views[name][0];
  $("description").textContent = activityItem ? "Showing events for " + activityItem.alias : views[name][1];
  $("add").hidden = $("help").hidden = name !== "keys";
  const auth = name === "authenticator";
  const accounts = state.items.filter(item => item.provider === "totp").length;
  const visibleItems = state.items.filter(item => (item.provider === "totp") === auth);
  $("add-account").hidden = !auth || !state.protection.method;
  $("add-account").disabled = !state.status.available;
  const context = $("context");
  context.hidden = !state.caller && name !== "approvals";
  context.replaceChildren();
  if (state.caller) {
    context.append(node("strong", "MCP session"), node("code", state.caller));
    if (name !== "approvals" && state.requests.length) {
      const review = node("a", "Review requests (" + state.requests.length + ") →");
      review.href = "#approvals";
      context.append(review);
    }
  } else if (name === "approvals") {
    context.textContent = "Standalone window. Ask the requesting agent to open Vault to see its session’s inbox.";
  }
  const showKeys = name === "keys" && visibleItems.length > 0;
  sort.hidden = !showKeys;
  $("results").hidden = name === "approvals" || ((name === "keys" || auth) && !visibleItems.length) || (name === "activity" && !state.activity.length);
  $("reset").hidden = name === "approvals" || (!activityItem && !search.value && (name !== "keys" || sort.value === "recent"));
  previousView = name;
  document.querySelectorAll("nav a").forEach(a => {
    if (a.hash === "#" + name) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  });
  $("manager").hidden = !state.manager;
  $("key-count").textContent = state.items.length - accounts;
  $("account-count").textContent = accounts;
  $("request-count").textContent = state.requests.length;
  $("request-count").classList.toggle("pending", state.requests.length > 0);
  $("add").disabled = !state.status.available;
  $("storage").textContent = storage() + (state.status.available ? "" : " unavailable");
  search.parentElement.hidden = $("results").hidden;
  search.placeholder = auth ? "Search accounts" : name === "activity" ? "Search events, aliases, addresses or sessions" : "Search aliases, tags or scopes";
  search.setAttribute("aria-label", search.placeholder);
  $("clear").hidden = name !== "activity" || !state.activity.length || !!activityItem || !!search.value;
  const activeButton = $("list").contains(document.activeElement) ? document.activeElement.getAttribute("aria-label") : null;
  $("list").replaceChildren(...(name === "keys" || auth ? renderKeys() : name === "approvals" ? renderRequests() : renderActivity()));
  if (activeButton) {
    const current = Array.from($("list").querySelectorAll("button")).find(b => b.getAttribute("aria-label") === activeButton);
    (current || $("main")).focus({preventScroll: true});
  }
  tick();
}

// The arrow joined to the confirming button. It opens one wider choice above
// the footer. Opening never moves the focus onto that choice, so reaching it
// takes a second deliberate step.
function split({ label, action }) {
  const toggle = button("", () => fold(choice.hidden), "primary");
  toggle.id = "more";
  toggle.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 15 6-6 6 6"/></svg>';
  toggle.setAttribute("aria-label", "More ways to allow");
  toggle.setAttribute("aria-controls", "more-choice");
  const choice = button(label, action);
  choice.id = "more-choice";
  const fold = open => {
    choice.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
  };
  fold(false);
  toggle.onkeydown = event => {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    fold(true);
    choice.focus();
  };
  choice.onkeydown = event => {
    if (event.key === "ArrowUp" || event.key === "ArrowDown") { event.preventDefault(); toggle.focus(); }
  };
  $("extra").onfocusout = event => { if (!$("extra").contains(event.relatedTarget)) fold(false); };
  return [toggle, choice];
}
/** Closes the open choice and reports whether there was one. */
function foldMore() {
  const choice = $("more-choice");
  if (!choice || choice.hidden) return false;
  const inside = $("extra").contains(document.activeElement);
  choice.hidden = true;
  $("more").setAttribute("aria-expanded", "false");
  if (inside) $("more").focus();
  return true;
}
function clearDialog() {
  for (const id of ["fields", "expiry", "aside", "extra"]) $(id).replaceChildren();
}
function clearWorkspace() {
  forgetUnlock();
  hideDisplay();
  state = activityItem = pendingId = dialogAction = undefined;
  lockError = "";
  previousView = "";
  clearTimeout(flashTimer);
  if ($("sidebar").classList.contains("open")) $("close-menu").click();
  if (dialog.open) dialog.close();
  editor.reset();
  clearDialog();
  search.value = "";
  sort.value = "recent";
  $("workspace").hidden = true;
  document.querySelector(".skip").hidden = true;
  $("notice").hidden = true;
  for (const id of ["list", "results", "context", "description", "key-count", "account-count", "request-count", "notice",
    "title", "form-error", "updated", "storage", "interval", "problem"]) {
    $(id).replaceChildren();
  }
}

// Separate from the automatic lock: an agent's request ends at its own time,
// whether or not Vault is unlocked.
let waiting;
function tickWaiting() {
  const line = $("lock-request");
  line.hidden = !waiting;
  if (!waiting) return;
  const { count, expiresAt } = waiting;
  const seconds = Math.ceil((expiresAt - Date.now()) / 1000);
  const time = Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
  line.textContent = seconds <= 0 ? "The agent request expired. Ask the agent to send it again."
    : count === 1 ? "An agent request is waiting. Expires in " + time
    : count + " agent requests are waiting. First expires in " + time;
}
function showLock(data) {
  const first = $("locked").hidden;
  if (first) { clearWorkspace(); waiting = undefined; }
  // Keep an expired notice on screen. A request that ended early just goes away.
  if (data.waiting || !waiting || waiting.expiresAt > Date.now()) waiting = data.waiting;
  tickWaiting();
  $("unavailable").hidden = true;
  document.title = "Locked · Agent Vault";
  const method = data.protection.method === "macos" ? "Touch ID or your Mac login" : "Windows Hello";
  $("unlock").dataset.method = data.protection.method;
  $("unlock-help").textContent = "Use " + method + " to unlock this session for " +
    data.protection.minutes + (data.protection.minutes === 1 ? " minute." : " minutes.") +
    " This also lets you show one verification code in this tab within 60 seconds.";
  $("return-manager").hidden = !data.manager;
  $("still-open").hidden = !data.open;
  if (data.open) $("still-open").firstChild.textContent = data.open + (data.open === 1 ? " credential stays" : " credentials stay") +
    " open for this agent session. The rest are locked. ";
  $("locked").hidden = false;
  if (first) {
    $("unlock-error").hidden = true;
    $("unlock").focus();
  }
}

function showUnavailable(code) {
  const first = $("unavailable").hidden;
  if (first) {
    clearWorkspace();
    attempts = 0;
    $("retry-status").textContent = "";
  }
  ended = endings.has(code);
  if (retrying) {
    $("retry-status").textContent = ended ? "" : "Still not connected. Attempt " + ++attempts + " at " + new Date().toLocaleTimeString() + ".";
  }
  $("offline-title").textContent = ended ? "This window has ended" : "Vault unavailable";
  $("retry").hidden = ended;
  $("locked").hidden = true;
  $("unavailable").hidden = false;
  document.title = "Unavailable · Agent Vault";
  // Unchanged text stays put so a screen reader does not repeat it every check.
  const help = errors.get(code) || "Vault did not respond. If it was closed or restarted, this window cannot reconnect. Close this tab and reopen Vault from the app or your agent.";
  if ($("offline-help").textContent !== help) $("offline-help").textContent = help;
  if (ended) $("offline-title").focus();
  else if (first || retrying) {
    $("retry").disabled = false;
    $("retry").focus();
  }
}

async function protect(verb, body = {}) {
  if (busy) return;
  busy = true;
  revision++;
  const manager = state?.manager;
  $("unlock").disabled = true;
  $("unlock").textContent = $("unlock").dataset.method === "macos" ? "Preparing Mac authentication…" : "Waiting for your device…";
  $("unlock-error").hidden = true;
  $("lock").disabled = $("interval").disabled = true;
  submit.disabled = true;
  try {
    const res = await localFetch("/api/vault/" + verb, { method: "POST", body: JSON.stringify(body),
      signal: AbortSignal.timeout(verb === "unlock" ? 100000 : 10000) });
    const result = await res.json();
    if (!res.ok || !result.ok) throw new Error(result.error);
    if (verb === "unlock" && !document.hidden && !suspended) firstDisplay = result.firstDisplay;
    if (result.protection.locked) showLock({ manager, protection: result.protection });
  } catch (err) {
    const message = errors.get(err.message) || "Unable to confirm the change. Reopen Agent Vault and try again.";
    const error = !$("locked").hidden ? $("unlock-error") : dialog.open ? $("form-error") : $("problem");
    if (verb === "lock") lockError = "Could not confirm that all sessions locked. " + message;
    error.textContent = verb === "lock" ? lockError : message;
    error.hidden = false;
  } finally {
    busy = false;
    $("lock").disabled = $("interval").disabled = submit.disabled = false;
    $("unlock").disabled = false;
    $("unlock").textContent = "Unlock Vault";
    void refresh();
  }
}
$("unlock").onclick = () => protect("unlock");
$("lock").onclick = $("lock-rest").onclick = () => protect("lock");
$("retry").onclick = () => {
  retrying = true;
  $("retry").disabled = true;
  $("retry-status").textContent = "Trying to connect…";
  // A check already in progress reports for this click.
  void refresh();
};
$("interval").onclick = () => {
  const select = node("select");
  select.setAttribute("aria-label", "Lock after");
  for (const minutes of [1, 5, 15, 30, 60]) {
    select.add(new Option(minutes + (minutes === 1 ? " minute" : " minutes"), String(minutes), false,
      minutes === state.protection.minutes));
  }
  openDialog("Automatic lock", "Save and lock all", () => protect("interval", { minutes: Number(select.value) }), [
    node("p", "Count from the last device verification. Activity and agent requests never extend the timer."),
    select, node("small", "Saving locks all Vault sessions using this data directory and cancels pending approvals."),
  ]);
};

// Forms with a secret field wait for a click, so typing meant for another
// window cannot land in them.
const opensItself = req => !!(req.run || req.program || req.http);
async function refresh() {
  if (loading || busy || suspended || ended) return;
  const before = revision;
  loading = true;
  let arrived = false;
  try {
    const response = await localFetch("/api/vault", { cache: "no-store", signal: AbortSignal.timeout(10000) });
    const data = await response.json();
    if (before !== revision) return;
    if (!response.ok) return showUnavailable(data.error);
    if (data.protection.locked || (data.protection.expiresAt && data.protection.expiresAt <= Date.now())) return showLock(data);
    arrived = incoming;
    incoming = false;
    const returning = !$("locked").hidden || !$("unavailable").hidden;
    $("unavailable").hidden = true;
    $("locked").hidden = true;
    $("workspace").hidden = false;
    document.querySelector(".skip").hidden = false;
    $("lock").hidden = $("interval").hidden = !data.protection.method;
    const firstLoad = !state;
    const changed = firstLoad || JSON.stringify(state) !== JSON.stringify(data);
    state = data;
    if (display && !data.items.some(item => item.id === display.id && item.updatedAt === display.revision)) { hideDisplay(); dialog.close(); }
    if (dialog.open && pendingId && !data.requests.some(req => req.id === pendingId)) {
      dialog.close();
      notify("This request is no longer pending.");
    }
    if (dialog.open && pendingId) {
      const req = data.requests.find(r => r.id === pendingId);
      if (req && (!req.available || !data.status.available)) {
        block();
        $("form-error").hidden = false;
        $("form-error").textContent = "Storage or access changed. Close and review this request again.";
      }
    }
    $("problem").hidden = state.status.available && !lockError;
    $("problem").textContent = lockError || (state.status.available ? ""
      : storage() + " is unavailable. Unlock or enable it, then refresh to add or use a credential.");
    $("updated").textContent = "Updated " + new Date().toLocaleTimeString();
    if (changed) render();
    if ((firstLoad || arrived) && !dialog.open && tab() === "approvals" && data.requests.length === 1 && opensItself(data.requests[0])) {
      review(data.requests[0]);
    } else if (arrived && data.requests.length) notify("A new agent request is waiting.");
    else if (returning) $("main").focus();
  } catch {
    if (before !== revision) return;
    showUnavailable();
  } finally {
    loading = false;
    if (before === revision) retrying = false;
    $("retry").disabled = false;
    if (before !== revision && !busy) void refresh();
  }
}

async function change(op, body, message) {
  if (busy) return;
  busy = true;
  const before = ++revision;
  for (const el of editor.elements) el.disabled = true;
  $("form-error").hidden = true;
  let error = "Unable to confirm the change. Refresh to check its status.";
  try {
    const response = await localFetch("/api/vault/" + op, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    if (before !== revision) return;
    if (response.status === 423) return showLock(state);
    const data = await response.json();
    if (before !== revision) return;
    if (!response.ok || !data.ok) {
      error = errors.get(data.error) || "The change was not accepted. Review your selection and try again.";
      throw new Error();
    }
    pendingId = undefined;
    dialog.close();
    notify(message);
    if (body.requestId) finish();
  } catch {
    if (before !== revision) return;
    $("form-error").textContent = error;
    $("form-error").hidden = false;
  } finally {
    for (const el of editor.elements) el.disabled = false;
    busy = false;
    void refresh();
  }
}

// Where buttons go, in every dialog:
// - The body holds what is being decided, inputs and choices. It scrolls. The
//   title and the footer do not, so every way out of the dialog stays in view.
// - The footer ends the dialog. Right: the way to leave without deciding, then
//   the one confirming action, last. A wider form of the same approval
//   (`more`) stays folded behind the arrow joined to it. Left (`aside`): the way to refuse or
//   remove, such as Deny request or Delete credential.
// - Buttons in the body only open another view or act on one row.
// - A request is allowed or denied. It expires by itself, so its dialog has
//   no third button. The × beside the title or Escape closes the dialog
//   and leaves the request pending. The title takes the focus there: Enter alone must
//   never approve, and must not deny either.
function openDialog(title, label, action, content, { danger = false, requestId, aside, more, cancel = "Cancel" } = {}) {
  $("notice").hidden = true;
  pendingId = requestId;
  dialogAction = action;
  $("title").textContent = title;
  $("form-error").hidden = true;
  fields.replaceChildren(...content);
  $("cancel").textContent = cancel;
  $("cancel").hidden = !!requestId;
  $("close").hidden = !requestId;
  submit.textContent = label;
  submit.disabled = false;
  submit.hidden = !action;
  const req = requestId && state.requests.find(r => r.id === requestId);
  $("expiry").replaceChildren(...(req ? [deadline(req)] : []));
  $("aside").replaceChildren(...(aside ? [aside] : []));
  $("extra").replaceChildren(...(more ? split(more) : []));
  tick();
  if (!state) return;
  submit.className = danger ? "danger" : "primary";
  if (!dialog.open) dialog.showModal();
  // Enter in a checkbox submits the form. This dialog can open while the user
  // is typing elsewhere, so an option must never take the initial focus.
  const focus = fields.querySelector("input:not(:disabled, [type=checkbox], [type=radio])") || (requestId ? $("title") : $("cancel"));
  focus.focus({ preventScroll: true });
  fields.scrollTop = 0;
}
const kinds = {
  "api-key": "API key", pat: "Personal access token", token: "Access token",
  "ssh-login": "SSH login", "ssh-key": "SSH private key", account: "Account login", database: "Database",
};
const simpleKinds = ["api-key", "pat", "token"];
const loginKind = kind => !!kind && !simpleKinds.includes(kind);
const dbPorts = { postgresql: 5432, mysql: 3306, mariadb: 3306, sqlserver: 1433, mongodb: 27017, redis: 6379, oracle: 1521, other: "" };
function labeled(text, field, hint) {
  const label = node("label", text);
  field.setAttribute("aria-label", text);
  label.append(field);
  if (hint) label.append(node("small", hint));
  return label;
}
function entry(type, value, max = 128) {
  const el = node("input");
  el.type = type;
  el.value = value ?? "";
  el.autocomplete = type === "password" ? "new-password" : "off";
  el.spellcheck = false;
  el.maxLength = max;
  return el;
}
function keyDetails(data, expanded = false) {
  const section = node("details", null, "key-details");
  section.open = expanded || !!(data?.expiresOn || data?.tags?.length || data?.scopes?.length);
  const expires = entry("date", data?.expiresOn);
  const tags = entry("text", data?.tags?.join(", "), 600);
  const scopes = entry("text", data?.scopes?.join(", "), 600);
  tags.placeholder = "work, production";
  scopes.placeholder = "read:docs, write:issues";
  section.append(node("summary", "Details · optional"),
    node("small", "Local labels only. Never enter secrets. Scopes describe permissions and do not grant access."),
    labeled("Block use from (UTC)", expires), labeled("Tags", tags), labeled("Permission scopes", scopes),
    node("small", "Separate tags and scopes with commas. Up to 12 per field."));
  const values = field => [...new Set(field.value.split(",").map(v => v.trim()).filter(Boolean))];
  return { section, read: kind => ({ kind, expiresOn: expires.value || undefined, tags: values(tags), scopes: values(scopes) }) };
}
const authModes = { bearer: "Authorization: Bearer (most services)", header: "Custom header", query: "Query parameter", basic: "Basic authentication" };
/** The user decides where a key may be sent. Leaving the address empty keeps it storage only. */
function apiFields(data) {
  const box = group("credential-fields api-access");
  const url = entry("url", data?.url, 512);
  url.placeholder = "https://api.example.com";
  const auth = node("select");
  for (const [id, text] of Object.entries(authModes)) auth.add(new Option(text, id));
  auth.value = data?.auth || "bearer";
  const name = entry("text", data?.name);
  const prefix = entry("text", data?.prefix, 32);
  prefix.placeholder = "Token";
  const nameLabel = labeled("Header name", name);
  const prefixLabel = labeled("Text before the key · optional", prefix);
  const options = group("credential-fields", labeled("Send key as", auth), nameLabel, prefixLabel);
  const update = () => {
    const mode = auth.value;
    options.hidden = !url.value.trim();
    const text = { header: "Header name", query: "Parameter name", basic: "Username · optional" }[mode] || "";
    nameLabel.firstChild.data = text;
    name.setAttribute("aria-label", text);
    name.placeholder = { header: "X-Api-Key", query: "api_key" }[mode] || "";
    nameLabel.hidden = mode === "bearer";
    prefixLabel.hidden = mode !== "header";
    name.required = !options.hidden && (mode === "header" || mode === "query");
  };
  url.oninput = update;
  auth.onchange = () => { name.value = prefix.value = ""; update(); };
  update();
  box.append(labeled("API address · optional", url,
    "Agents can request calls under this HTTPS address only. You review them. Leave empty to only store the key."), options);
  return { box, clear() { url.value = ""; update(); }, read() {
    if (!url.value.trim()) return null;
    const mode = auth.value;
    return { url: url.value.trim(), auth: mode,
      ...(mode !== "bearer" && name.value.trim() ? { name: name.value.trim() } : {}),
      ...(mode === "header" && prefix.value.trim() ? { prefix: prefix.value.trim() } : {}) };
  } };
}
const programList = field => [...new Set(field.value.split(",").map(v => v.trim()).filter(Boolean))];
function programInput(programs) {
  const field = entry("text", programs?.join(", "), 800);
  field.placeholder = "psql";
  field.pattern = "\\s*[A-Za-z0-9_][A-Za-z0-9._+\\-]*(\\s*,\\s*[A-Za-z0-9_][A-Za-z0-9._+\\-]*)*\\s*,?\\s*";
  field.title = "Program names without paths or arguments";
  return field;
}
const programField = field => labeled("Only for program · optional", field,
  "Agent sessions you allow can use this credential with these programs, such as psql. Vault refuses all others. Separate several with commas. Leave empty to allow any program.");
function editDetails(item) {
  const details = keyDetails(item.details, true);
  const kind = item.details?.kind || "api-key";
  const select = node("select");
  for (const id of simpleKinds) select.add(new Option(kinds[id], id));
  select.value = kind;
  const controls = loginKind(kind) ? [] : [labeled("Credential type", select)];
  const api = item.provider === "generic" && !loginKind(kind) ? apiFields(item.api) : null;
  if (api) controls.push(api.box);
  const programs = programInput(item.programs);
  controls.push(programField(programs));
  openDialog("Edit details", "Save details", () =>
    change("details", { id: item.id, revision: item.updatedAt, details: details.read(loginKind(kind) ? kind : select.value), api: api?.read(), programs: programList(programs) }, "Details updated."),
    [pairs({ Alias: item.alias, Service: services[item.provider] }), ...controls, details.section]);
}

function credentialFields(kind, draft) {
  const box = group("credential-fields");
  const connections = {};
  const add = (key, label, type = "text", max = 128) => {
    const el = entry(type, draft[key], max);
    connections[key] = el;
    el.required = true;
    box.append(labeled(label, el));
    return el;
  };
  if (kind === "account") {
    add("url", "Sign-in URL", "url", 512).placeholder = "https://example.com";
  } else if (loginKind(kind)) {
    const engine = node("select");
    if (kind === "database") {
      for (const [id, name] of Object.entries({ postgresql: "PostgreSQL", mysql: "MySQL", mariadb: "MariaDB", sqlserver: "SQL Server",
        mongodb: "MongoDB", redis: "Redis", oracle: "Oracle", other: "Other" })) engine.add(new Option(name, id));
      engine.value = draft.engine || "postgresql";
      connections.engine = engine;
      box.append(labeled("Database type", engine));
    }
    const host = add("host", "Host", "text", 253);
    host.placeholder = "server.example.com";
    const port = add("port", "Port", "number");
    port.min = 1;
    port.max = 65535;
    port.value = draft.port ?? (kind === "database" ? dbPorts[engine.value] : 22);
    engine.onchange = () => { port.value = dbPorts[engine.value]; };
    box.append(group("host-port", host.parentElement, port.parentElement));
    if (kind === "database") add("database", "Database name");
  }
  if (loginKind(kind)) add("username", "Username");
  if (kind === "ssh-login" || kind === "ssh-key") {
    const pin = add("fingerprint", "SSH host fingerprint · optional", "text", 50);
    pin.required = false;
    pin.placeholder = "SHA256:…";
    pin.pattern = "SHA256:[A-Za-z0-9+\\/]{43}";
    box.append(node("small", "For your own reference. Compare it when your SSH program asks to trust the server."));
  }
  const ssh = kind === "ssh-key";
  const secret = entry("password", "", loginKind(kind) ? 2048 : 8192);
  secret.className = "key-entry";
  secret.required = true;
  const passphrase = entry("password", "", 2048);
  let privateKey = "";
  if (ssh) {
    const file = entry("file");
    const note = node("small", "Choose a private key file or paste a multiline key into the masked field.");
    const setKey = text => {
      privateKey = text.length <= 16384 && text.includes("PRIVATE KEY-----") ? text : "";
      secret.value = privateKey ? "••••••••" : "";
      note.textContent = privateKey ? "Private key ready. Save to finish." : "Use an OpenSSH or PEM private key up to 16 KB.";
    };
    secret.placeholder = "Paste private key";
    secret.onpaste = event => {
      event.preventDefault();
      file.value = "";
      setKey(event.clipboardData?.getData("text/plain") || "");
    };
    secret.oninput = () => { file.value = ""; setKey(""); };
    file.onchange = async () => {
      const selected = file.files[0];
      if (!selected) return;
      secret.value = privateKey = "";
      try {
        const text = selected.size <= 16384 ? await selected.text() : "";
        if (file.files[0] === selected && fields.contains(file)) setKey(text);
      } catch { setKey(""); }
    };
    box.append(labeled("Private key file", file), labeled("Private key", secret), note, labeled("Passphrase · optional", passphrase));
  } else {
    box.append(labeled(loginKind(kind) ? "Password" : kinds[kind], secret));
  }
  box.append(node("small", "Saved in " + storage() + ". Agents never see these fields. " +
    (ssh ? "Programs you allow receive the private key." : "Programs you allow receive the " + (loginKind(kind) ? "password." : "key."))));
  return { box, read() {
    const connection = Object.fromEntries(Object.entries(connections).map(([k, el]) => [k, k === "port" ? Number(el.value) : el.value.trim()]));
    if (!connection.fingerprint) delete connection.fingerprint;
    const value = ssh ? { connection, privateKey, passphrase: passphrase.value || undefined }
      : loginKind(kind) ? { connection, password: secret.value } : secret.value;
    privateKey = secret.value = passphrase.value = "";
    if (ssh) box.querySelector("input[type=file]").value = "";
    return value;
  } };
}
function keyDialog(item, request, profile = {}) {
  const draft = request?.prefill || item?.details || {};
  const content = [];
  const alias = entry("text", item?.alias || request?.alias, 96);
  alias.required = true;
  alias.placeholder = "Development server";
  const type = node("select");
  for (const [id, name] of Object.entries(kinds)) {
    if (!loginKind(id) || (request?.provider || item?.provider || "generic") === "generic") type.add(new Option(name, id));
  }
  type.value = draft.kind || "api-key";
  const provider = node("select");
  for (const [id, name] of Object.entries(services)) if (id !== "totp") provider.add(new Option(name, id));
  const service = labeled("Service", provider, "Choose Any service and set its API address below. Brave Search has a built-in web search.");
  const details = keyDetails(draft);
  let input = credentialFields(type.value, { ...draft, ...profile });
  const api = apiFields(draft.api);
  const showApi = () => {
    api.box.hidden = !!item || loginKind(type.value) || (request ? request.provider : provider.value) !== "generic";
    if (api.box.hidden) api.clear(); // a hidden required field would block saving
  };
  provider.onchange = showApi;
  showApi();
  if (item) {
    content.push(pairs({ Alias: item.alias, Type: kinds[type.value] }), node("small", "Replaces the stored credential. Sessions you allowed must ask again."));
  } else {
    if (request) {
      content.push(pairs({ Session: request.caller, Service: services[request.provider] }));
      if (request.prefill) content.push(node("p", "Suggested by your agent. Check each field before adding the secret.", "suggestion"));
    }
    content.push(labeled("Credential type", type), labeled("Alias", alias, "A public label. Never enter secrets here."));
    if (!request) content.push(service);
  }
  service.hidden = loginKind(type.value);
  type.onchange = () => {
    const next = credentialFields(type.value, type.value === draft.kind ? draft : {});
    input.box.replaceWith(next.box);
    input = next;
    service.hidden = loginKind(type.value);
    if (service.hidden) provider.value = "generic";
    showApi();
    $("form-error").hidden = true;
  };
  const programs = programInput(draft.programs);
  content.push(input.box, api.box);
  if (!item) content.push(programField(programs));
  content.push(details.section);
  if (request) content.push(node("small", "Saving also lets this session use the credential" + (state.protection.method ? " until Vault locks." : " until it ends.")));
  const save = () => {
    const value = input.read();
    const annotations = details.read(type.value);
    if (item) return change("rotate", { id: item.id, revision: item.updatedAt, value, details: annotations }, "Credential replaced.");
    const body = { alias: alias.value.trim(), provider: request ? request.provider : provider.value, value, details: annotations };
    if (!api.box.hidden) body.api = api.read();
    body.programs = programList(programs);
    if (request) body.requestId = request.id;
    return change("create", body, request ? "Credential saved. This session can use it." : "Credential saved privately.");
  };
  openDialog(item ? "Replace credential" : "Add credential", item ? "Replace credential" : request ? "Save credential" : "Save privately", save, content, { requestId: request?.id, aside: request && denyButton(request) });
}
async function viewConnection(item) {
  const before = revision;
  const owner = fields.firstChild;
  try {
    const response = await localFetch("/api/vault/connection", { method: "POST", body: JSON.stringify({ id: item.id, revision: item.updatedAt }) });
    const data = await response.json();
    if (!dialog.open || before !== revision || !state || owner !== fields.firstChild) return;
    if (response.status === 423) return showLock(state);
    if (!response.ok) throw new Error();
    const labels = { engine: "Database type", host: "Host", port: "Port", username: "Username", url: "Sign-in URL", database: "Database", fingerprint: "Host fingerprint" };
    const values = Object.fromEntries(Object.entries(data.connection).map(([k, v]) => [labels[k], String(v)]));
    openDialog("Connection details", "Replace credential", () => keyDialog(item, null, data.connection),
      [pairs({ Alias: item.alias, ...values }), node("small", "Only visible here. Replace the credential to change these fields.")], { cancel: "Done" });
  } catch {
    if (before === revision && dialog.open) {
      $("form-error").textContent = "Unable to open this connection. Close and try again.";
      $("form-error").hidden = false;
    }
  }
}

// Never write the one-use unlock to storage, the URL or the document.
let firstDisplay;
function forgetUnlock() {
  firstDisplay = undefined;
  if ($("display-hint") && !busy) {
    $("display-hint").textContent = "Verify on your device to show codes for up to 90 seconds.";
    submit.textContent = "Verify and show";
  }
}
let display;
let decoder;
function loadDecoder() {
  if (!decoder) decoder = new Promise((resolve, reject) => {
    const script = node("script");
    script.src = "/jsQR.js";
    script.onload = () => resolve(window.jsQR);
    script.onerror = () => { decoder = undefined; reject(new Error()); };
    document.head.append(script);
  });
  return decoder;
}

async function readQR(file) {
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) || file.size > 8 * 1024 * 1024) throw new Error();
  const decode = await loadDecoder();
  const bitmap = await createImageBitmap(file);
  const canvas = node("canvas");
  try {
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext("2d");
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
    try {
      const result = decode(pixels.data, pixels.width, pixels.height);
      if (!result || !/^otpauth:\/\/totp\//i.test(result.data)) throw new Error();
      return result.data;
    } finally { pixels.data.fill(0); }
  } finally {
    bitmap.close();
    canvas.width = canvas.height = 0;
  }
}

function accountDialog(item) {
  const alias = node("input");
  alias.required = true;
  alias.maxLength = 96;
  alias.autocomplete = "off";
  alias.placeholder = "Work sign-in";
  const label = node("label", "Public alias");
  label.append(alias, node("small", "Use a recognizable name. Keep your setup key out of the alias."));
  const secret = node("input", null, "key-entry");
  secret.type = "password";
  secret.required = true;
  secret.maxLength = 4096;
  secret.autocomplete = "new-password";
  secret.spellcheck = false;
  const key = node("label", "Setup key");
  key.append(secret, node("small", "Enter the Base32 setup key or use a QR image below. A six-digit code cannot set up an account."));
  const picker = node("input");
  picker.type = "file";
  picker.accept = "image/png,image/jpeg,image/webp";
  const upload = node("label", "Import QR image");
  const hint = node("small", "Decoded on this device. Keep the original image private.");
  hint.setAttribute("role", "status");
  upload.append(picker, hint);
  picker.onchange = async () => {
    const file = picker.files[0];
    if (!file) return;
    picker.value = secret.value = "";
    hint.textContent = "Reading locally…";
    submit.disabled = picker.disabled = secret.disabled = true;
    try {
      const uri = await readQR(file);
      if (dialog.open && fields.contains(secret)) {
        secret.value = uri;
        hint.textContent = "QR image read. Save to finish setup.";
      }
    } catch {
      hint.textContent = "Use a clear TOTP QR image under 8 MB, or enter the setup key.";
    } finally {
      if (dialog.open && fields.contains(secret)) submit.disabled = picker.disabled = secret.disabled = false;
    }
  };
  openDialog(item ? "Replace setup key" : "Add account", item ? "Replace setup key" : "Save account", () => {
    const value = secret.value;
    secret.value = "";
    if (item) return change("rotate", { id: item.id, value }, "Setup key replaced.");
    return change("create", { alias: alias.value.trim(), provider: "totp", value }, "Authenticator account saved privately.");
  }, [
    item ? pairs({ Account: item.alias }) : label, key, upload,
    node("small", "Saved in " + storage() + ". Keep your service’s recovery codes separately."),
  ]);
}

function hideDisplay() {
  if (!display) return;
  const { token, digits } = display;
  display = undefined;
  digits.textContent = "";
  void localFetch("/api/vault/hide-code", { method: "POST", body: JSON.stringify({ token }), keepalive: true }).catch(() => {});
}

async function tickDisplay() {
  const active = display;
  const now = Date.now();
  if (!dialog.open || document.hidden || now >= active.until) {
    hideDisplay();
    dialog.close();
    return;
  }
  if (active.loading) return;
  if (now >= active.expiresAt) {
    active.digits.textContent = "";
    active.remaining.textContent = "Updating code…";
    active.loading = true;
    try {
      const response = await localFetch("/api/vault/refresh-code", {
        method: "POST", body: JSON.stringify({ token: active.token }), signal: AbortSignal.timeout(8000),
      });
      const next = await response.json();
      if (active !== display) return;
      if (!response.ok || !dialog.open || document.hidden || Date.now() >= active.until) throw new Error();
      active.expiresAt = next.expiresAt;
      active.digits.textContent = next.code;
    } catch {
      if (active === display) {
        hideDisplay();
        dialog.close();
        void refresh();
      }
      return;
    } finally { active.loading = false; }
  }
  const seconds = Math.max(0, Math.ceil((active.expiresAt - Date.now()) / 1000));
  active.remaining.textContent = "New code in " + seconds + "s · Hides in " + Math.max(0, Math.ceil((active.until - Date.now()) / 1000)) + "s";
  active.progress.value = seconds;
}

async function reveal(item, request) {
  const before = ++revision;
  const unlockToken = firstDisplay && Date.now() < firstDisplay.until ? firstDisplay.token : undefined;
  firstDisplay = undefined;
  busy = true;
  submit.disabled = $("cancel").disabled = true;
  submit.textContent = unlockToken ? "Showing code…" : "Waiting for your device…";
  $("form-error").hidden = true;
  try {
    const body = request ? { requestId: request.id } : { id: item.id, revision: item.updatedAt };
    const response = await localFetch("/api/vault/show-code", {
      method: "POST", body: JSON.stringify({ ...body, unlockToken }), signal: AbortSignal.timeout(100000),
    });
    const data = await response.json();
    if (before !== revision || !dialog.open || !state) return;
    if (response.status === 423) return showLock(state);
    if (!response.ok) throw new Error(data.error);
    const digits = node("div", data.code, "verification-code");
    const remaining = node("small");
    const progress = node("progress");
    progress.max = data.period;
    progress.setAttribute("aria-label", "Seconds remaining");
    display = { id: item.id, revision: item.updatedAt, token: data.token, until: data.until,
      expiresAt: data.expiresAt, digits, progress, remaining };
    if (document.hidden || Date.now() >= data.until) { hideDisplay(); dialog.close(); return; }
    openDialog(item.alias, "", null, [
      group("auth-code", digits, progress, remaining),
      node("p", "Enter this code directly in the service you opened. Never send it in chat."),
      ...(request ? [node("small", "The session can see only that the code was displayed.")] : []),
    ], { cancel: "Hide code" });
  } catch (err) {
    if (before !== revision) return;
    $("form-error").hidden = false;
    $("form-error").textContent = errors.get(err.message) || "Could not display a code. Try again.";
  } finally {
    busy = false;
    submit.disabled = $("cancel").disabled = false;
    forgetUnlock();
    void refresh();
  }
}

function reviewCode(item, request) {
  const active = item && state.status.available && state.protection.method && item.provider === "totp" &&
    (!request || (request.available && request.caller === state.caller));
  const recent = firstDisplay && Date.now() < firstDisplay.until;
  const hint = node("p", recent ? "You just unlocked Vault. Show codes for up to 90 seconds without another device check."
    : "Verify on your device to show codes for up to 90 seconds.");
  hint.id = "display-hint";
  const content = [
    pairs({ Account: item?.alias || request?.alias, ...(request ? { Session: request.caller } : {}) }),
    active ? hint : node("p", "This account is unavailable. Check the device and the account."),
    node("small", "Only continue if you started this sign-in. Enter the code directly in the trusted app or website."),
  ];
  openDialog(request ? "Review sign-in request" : "Show verification code?", recent ? "Show code" : "Verify and show",
    active ? () => reveal(item, request) : null, content, { requestId: request?.id, aside: request && denyButton(request) });
}

function manage(item) {
  const auth = item.provider === "totp";
  const { id, grants } = item;
  const last = state.activity.find(event => event.id === item.id && event.action === "success");
  const remove = () => openDialog(auth ? "Delete account?" : "Delete credential?", auth ? "Delete account" : "Delete credential", () =>
    change("delete", { id }, "Credential deleted."), [
      pairs({ Alias: item.alias, Service: services[item.provider] }),
      node("p", auth ? "Confirm you have another way to sign in first. This removes the local setup key and does not disable two-factor authentication at the service." : "This removes the local credential. Sessions can no longer use it. It cannot be undone. The credential remains active at the provider."),
    ], { danger: true });
  const history = button("View activity", () => {
    dialog.close();
    activityItem = { id, alias: item.alias };
    go("activity");
    search.focus();
  });
  const replace = auth ? button("Replace setup key", () => accountDialog(item)) : loginKind(item.details?.kind) ? button("View connection", () => viewConnection(item)) : button("Replace credential", () => keyDialog(item));
  const del = button(auth ? "Delete account" : "Delete credential", remove, "danger");
  replace.disabled = del.disabled = !state.status.available;
  const reading = state.reads?.includes(id);
  const content = [
    pairs({ Alias: item.alias, Service: services[item.provider], Updated: date(item.updatedAt),
      "Last use": last ? date(last.at) : "No recent record" }),
    ...(auth ? [node("small", "Only you can see verification codes. Keep backup codes from your service in a safe place.")]
      : [pairs({ Type: kinds[item.details?.kind || "api-key"], "Block from": item.details?.expiresOn || "No expiry set",
        ...(item.provider === "generic" && !loginKind(item.details?.kind) ? { "API address": item.api?.url || "Not set. Storage only" } : {}),
        "Only for": onlyFor(item), Tags: item.details?.tags.join(", ") || "—", Scopes: item.details?.scopes.join(", ") || "—" })]),
    group("actions", ...(auth ? [] : [button("Edit details", () => editDetails(item))]), replace, history),
    ...(reading ? [node("h3", "Session allowance"), group("line",
      node("span", "This session can send GET requests under " + item.api.url + " without a review."),
      button("Stop", () => change("stop-reads", { id }, "GET requests need your review again.")))] : []),
  ];
  if (!auth) {
    content.push(node("h3", "Agent sessions"), node("p", !grants.length ? "No session can use this now. The first use asks you."
      : (state.open?.[id] === "session" ? "This session can use it until it ends, even after the automatic lock."
        : state.open?.[id] && state.protection.method ? "This session can use it until Vault locks." : "These sessions can use it until they end or you revoke them.") + " Later commands do not ask again."));
    for (const caller of grants) {
      content.push(group("line", node("span", caller, "caller"), button("Revoke", () =>
        change("revoke", { id, caller }, "This session can no longer use the credential."))));
    }
  }
  openDialog(auth ? "Manage account" : "Manage credential", "", null, content, { cancel: "Done", aside: del });
}
function denyButton(req) {
  return button("Deny request", () => change("deny", { requestId: req.id }, "Request denied."), "danger");
}
// The first use of a credential in a session. Later commands do not ask.
function reviewRun(req) {
  const item = state.items.find(entry => entry.id === req.itemId);
  const active = item && state.status.available && req.available && req.caller === state.caller;
  const allow = scope => change("allow", { requestId: req.id, revision: req.updatedAt, ...(scope ? { scope } : {}) },
    scope ? "Open until this session ends." : "Open until Vault locks.");
  const locks = !!state.protection.method;
  const content = [pairs({ Alias: req.alias, ...(item ? { "Only for": onlyFor(item) } : {}), Session: req.caller, Program: req.run.path }),
    node("h3", "First command"), node("pre", req.run.command, "request-note")];
  if (active) {
    content.push(node("p", "Later commands in this session do not ask again. Only this credential opens."));
    if (!item.programs) content.push(node("p", "Any program this session runs can use it. Set one in Manage → Edit details.", "warning"));
    content.push(node("small", locks ? "To keep it open after the automatic lock, until the session ends, open the arrow. Lock all closes it at any time."
      : "It stays open until the session ends or you revoke it in Manage."));
  } else content.push(node("p", "This credential cannot be used by this program. Check the alias, expiry and allowed programs.", "warning"));
  openDialog("Let this session use " + req.alias + "?", locks ? "Allow until Vault locks" : "Allow for this session",
    active ? () => allow(locks ? undefined : "session") : null, content, { requestId: req.id, aside: denyButton(req),
      more: active && locks && { label: "Allow for this session", action: () => allow("session") } });
}
// The agent asks and the user edits the list.
function reviewProgram(req) {
  const item = state.items.find(entry => entry.id === req.itemId);
  const active = item && req.available && req.caller === state.caller;
  const content = [pairs({ Alias: req.alias, Session: req.caller, ...(item ? { "Now only for": onlyFor(item) } : {}), "Agent asks to add": req.program })];
  let programs;
  if (active) {
    programs = programInput([...item.programs || [], req.program].filter((v, i, all) => all.indexOf(v) === i));
    // Enter alone must never approve a request.
    programs.onkeydown = event => { if (event.key === "Enter") event.preventDefault(); };
    const effect = node("p");
    const update = () => {
      const any = !programList(programs).length;
      effect.textContent = any ? "Any program will be able to use this credential." : "Every other program stays refused.";
      effect.className = any ? "warning" : "";
    };
    programs.oninput = update;
    update();
    content.push(labeled("Only for program", programs, "Separate several with commas. Leave empty to allow any program."), effect);
    if (/^(?:node|bun|deno|python[\d.]*|ruby|perl|php|env|xargs|(?:ba|z|fi|da|k)?sh|cmd|pwsh|powershell)$/i.test(req.program)) {
      content.push(node("p", req.program + " runs any script it is given, so this allows much more than one tool.", "warning"));
    }
    content.push(node("small", "The list stays until you change it. This session can use the credential without asking again" +
      (state.open?.[item.id] === "session" || !state.protection.method ? " until it ends." : " until Vault locks.")));
  } else content.push(node("p", "This credential is unavailable. Check the alias and its expiry.", "warning"));
  openDialog("Let " + req.program + " use " + req.alias + "?", "Save change", active ? () => change("programs",
    { requestId: req.id, revision: req.updatedAt, programs: programList(programs) }, "Allowed programs updated.") : null,
    content, { requestId: req.id, aside: denyButton(req) });
  $("title").focus({ preventScroll: true });
}
function reviewApi(req) {
  const { method, url, headers, body } = req.http;
  const active = state.status.available && req.available && req.sendsKeyAs && state.caller === req.caller;
  const { host } = new URL(url);
  const content = [pairs({ Alias: req.alias, Session: req.caller, Destination: host })];
  if (active) {
    // Above the request, so a long body cannot push it out of view.
    if (method !== "GET" && method !== "HEAD") content.push(node("p", "This request can change data at the service.", "warning"));
    content.push(node("h3", "Exact request"), node("pre", method + " " + url, "request-note"),
      node("pre", [req.sendsKeyAs, ...Object.entries(headers).map(([k, v]) => k + ": " + v)].join("\n"), "request-note"));
    if (body !== undefined) content.push(node("h3", "Body"), node("pre", body, "request-note"));
    content.push(node("p", "Vault sends this once and adds the key itself. The agent receives the reply with the key removed."));
    if (req.sessionScope) content.push(node("small", "The arrow beside Allow once can allow every GET with this key under " + req.sessionScope +
      " for this session. Those run without a review, and some services change data on GET. Activity lists each one. It ends when Vault locks, the session ends, the key or its address changes, or you stop it in Manage."));
  } else {
    content.push(node("p", "The key or this session is unavailable. Check storage and the credential, then review again.", "warning"));
  }
  openDialog(active ? "Allow request to " + host + "?" : "Review request", "Allow once",
    active ? () => change("approve", { requestId: req.id }, "Approved one request to " + host + ".") : null,
    content, { requestId: req.id, aside: denyButton(req), more: active && req.sessionScope && { label: "Allow GET for this session",
      action: () => change("approve", { requestId: req.id, scope: "session" }, "Allowed GET requests to " + host + " for this session.") } });
}
function review(req) {
  if (req.kind === "access" && req.http) return reviewApi(req);
  if (req.run) return reviewRun(req);
  if (req.program) return reviewProgram(req);
  if (req.kind === "authentication") return reviewCode(state.items.find(item => item.id === req.itemId), req);
  if (req.kind === "save" && state.status.available) return keyDialog(null, req);
  const operation = req.operation || (req.provider === "brave-search"
    ? { id: "web-search", destination: "api.search.brave.com" } : null);
  const active = state.status.available && req.kind === "access" && operation?.id === "web-search"
    && operation.destination && req.available !== false && state.caller === req.caller
    && state.items.some(item => item.id === req.itemId);
  const content = [pairs({
    Session: req.caller, Alias: req.alias, Service: services[req.provider], Expires: date(req.expiresAt),
  })];
  if (active) {
    content.push(node("h3", "Exact query"), node("div", req.query, "request-note"),
      node("p", "Vault will send this query and the stored key to " + operation.destination +
        " once. Only search results return to this session."));
  } else {
    content.push(node("p", "The key or this session is unavailable. Check storage and the credential, then review again.", "warning"));
  }
  const service = services[req.provider] || req.provider;
  openDialog(active ? "Allow " + service + "?" : "Review request", "Allow once",
    active ? () => change("approve", { requestId: req.id }, "Approved one " + service + " request.") : null,
    content, { requestId: req.id, aside: denyButton(req) });
}

// Enter on a choice changes nothing and must not confirm the dialog either.
editor.onkeydown = event => {
  if (event.key === "Enter" && event.target.matches("input[type=checkbox], input[type=radio]")) event.preventDefault();
};
editor.onsubmit = event => {
  event.preventDefault();
  if (!busy && !submit.disabled) dialogAction?.();
};
// Escape closes an open choice first, then the dialog.
dialog.onkeydown = event => { if (event.key === "Escape" && foldMore()) event.preventDefault(); };
dialog.oncancel = event => { if (busy || foldMore()) event.preventDefault(); };
dialog.onclick = event => { if (!$("extra").contains(event.target)) foldMore(); };
dialog.onclose = () => {
  if (dialog.open) return;
  hideDisplay();
  pendingId = undefined;
  dialogAction = undefined;
  editor.reset();
  clearDialog();
};
window.addEventListener("pagehide", () => {
  suspended = true;
  revision++;
  if (state?.protection.method) showLock(state);
  else clearWorkspace();
});
window.addEventListener("pageshow", event => { suspended = false; void refresh(); if (event.persisted) void watch(); });
document.addEventListener("visibilitychange", () => {
  if (document.hidden) forgetUnlock();
  if (document.hidden && display) { hideDisplay(); dialog.close(); }
  if (!document.hidden) { tick(); void refresh(); }
});
$("cancel").onclick = $("close").onclick = () => dialog.close();
$("add-account").onclick = () => accountDialog();
$("add").onclick = () => keyDialog();
$("clear").onclick = () => openDialog("Clear activity?", "Confirm clear", () =>
  change("clear", {}, "Activity cleared."), [node("p", "This deletes the local activity history. Keys and session access stay in place.")],
  { danger: true });
$("refresh").onclick = refresh;
$("reset").onclick = () => {
  search.value = "";
  sort.value = "recent";
  activityItem = undefined;
  render();
  search.focus();
};
sort.onchange = search.oninput = render;
setInterval(tick, 1000);
window.addEventListener("hashchange", render);

// A tab with one history entry can close itself, so views replace the entry.
function go(name) {
  history.replaceState(null, "", "#" + name);
  render();
}
document.addEventListener("click", event => {
  const link = event.target.closest?.('a[href^="#"]:not(.skip)');
  if (!link) return;
  event.preventDefault();
  go(link.hash.slice(1));
});

// Vault opens a tab for each request it cannot show in a visible one. Such a
// tab closes when its work is done, unless the user starts to use it.
let incoming = false;
let closing;
const brief = location.hash === "#approvals";
const stay = () => clearTimeout(closing);
document.addEventListener("pointerdown", stay, true);
document.addEventListener("keydown", stay, true);
function finish() {
  if (!brief) return;
  clearTimeout(closing);
  closing = setTimeout(() => {
    if (state && !state.requests.length && !dialog.open && !display) window.close();
  }, 2500);
}
/** The open request tells Vault that this tab exists and whether it is in view. */
async function watch() {
  const inView = () => document.hidden ? "0" : "1";
  const report = () => { void localFetch("/api/watch?visible=" + inView(), { method: "POST" }).catch(() => {}); };
  let known = false;
  try {
    const response = await localFetch("/api/watch?visible=" + inView());
    if (!response.ok || !response.body) return;
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let text = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!known) { known = true; document.addEventListener("visibilitychange", report); }
      const lines = (text + value).split("\n");
      text = lines.pop();
      for (const line of lines) {
        const event = JSON.parse(line);
        if (event.replaced) {
          revision++;
          showUnavailable("replaced");
          window.close();
          return;
        }
        if (!event.show) continue;
        stay();
        incoming = event.show === "approvals";
        if (!dialog.open && state && tab() !== event.show) go(event.show);
        else if (!state) history.replaceState(null, "", "#" + event.show);
        void refresh();
      }
    }
  } catch { /* The connection ended. Check why below. */ }
  finally { document.removeEventListener("visibilitychange", report); }
  if (!known || suspended) return;
  // The agent session is over. Nothing in this tab can work again.
  await refresh();
  setTimeout(async () => {
    await refresh();
    if (!$("unavailable").hidden) window.close();
    else if (!suspended) void watch();
  }, 1500);
}
window.addEventListener("focus", refresh);
void refresh();
void watch();
setInterval(() => { if (!document.hidden) void refresh(); }, 2000);
