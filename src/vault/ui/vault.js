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
let visibility = "all";
const sort = $("sort");
const views = {
  keys: ["API keys", "Store keys on this computer and choose which sessions can find their aliases."],
  authenticator: ["Authenticator", "Generate verification codes on this device. Share only an alias with an agent."],
  approvals: ["Approvals", "Review requests to save a key or allow a single action."],
  activity: ["Activity", "Review local key changes, sharing decisions and action results."],
};
const services = { totp: "Authenticator", generic: "Storage only", "brave-search": "Brave Search" };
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
  "invalid-details": "Check the date and labels. Separate tags and scopes with commas. Spaces within labels are not supported.",
  "invalid-input": "Check the alias and service, then try again.",
  "access-changed": "Access has changed. Start a new request.",
  "not-available": "This key or its grant has changed. Start a new request.",
  "invalid-item": "Enter a short, unique alias and choose a service.",
  "invalid-value": "Use a nonempty, single-line key. Keep the key out of its alias.",
  "duplicate-alias": "This alias already exists. Choose a different name or replace the existing key.",
  "backend-unavailable": "Unlock the system key store, then refresh the vault.",
  "invalid-storage": "Local Vault metadata is unavailable. Check the storage location.",
  "request-expired": "This request has expired. Ask the agent to send another request.",
  "invalid-request": "The request is no longer available. Refresh the vault.",
  "not-found": "This item is no longer available. Refresh the vault.",
  "busy": "Another change is in progress. Please try again.",
  "store-failed": "The system key store could not complete the change. Refresh to check its status.",
  "invalid-caller": "Open Agent Vault from the requesting MCP session.",
  "invalid-session": "Reopen Agent Vault from the local launcher.",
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
    const kind = item.grants.length ? "shared" : "private";
    return (visibility === "all" || visibility === kind)
      && [item.alias, item.provider, services[item.provider], kinds[item.details?.kind || "api-key"], item.details?.kind || "", ...item.details?.tags || [], ...item.details?.scopes || []].some(v => v.normalize("NFKC").toLowerCase().includes(term));
  });
  filtered.sort((a, b) => {
    if (sort.value === "expiry") return (a.details?.expiresOn || "~").localeCompare(b.details?.expiresOn || "~");
    if (sort.value === "recent") return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
    if (sort.value === "service" && a.provider !== b.provider) return services[a.provider].localeCompare(services[b.provider]);
    return a.alias.localeCompare(b.alias);
  });
  const soon = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
  const due = filtered.filter(item => item.details?.expiresOn && item.details.expiresOn <= soon).length;
  $("results").textContent = filtered.length + " of " + items.length + (auth ? " accounts" : " keys") +
    (due ? " · " + due + " expired or due within 7 days" : "");
  if (!items.length) {
    if (auth) return [empty("authenticator", "Add your first account", "Choose Add account to import a QR image or enter a setup key. Your device verifies you before showing a code.")];
    return [empty("keys", "Keep your first key here",
      "Use Add key to enter an API key in this window. Only aliases you choose to share appear in agent searches.")];
  }
  if (!filtered.length) {
    if (auth) return [empty("authenticator", "No matching accounts", "Try another alias or visibility filter.")];
    return [empty("keys", "No matching keys", "Try another alias, service or visibility filter.")];
  }
  return filtered.map(item => {
    const count = item.grants.length;
    const manageKey = button("Manage", () => manage(item));
    manageKey.setAttribute("aria-label", "Manage " + item.alias);
    const shared = state.caller && item.grants.includes(state.caller);
    const info = identity(item.alias, item.provider);
    const details = item.details;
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
    if (state.caller && !shared) {
      const caller = state.caller;
      controls.prepend(button("Share alias", () => openDialog("Share this alias?", "Share alias", () =>
        change("grant", { id: item.id, caller }, "Alias shared with this session."),
        [pairs({ Alias: item.alias, Session: caller, Service: services[item.provider] }),
          node("p", "The session can find this alias and service. Key values and local details stay private.")])));
    }
    return group("item", info,
      group("", node("span", count ? "Discoverable" : "Private", count ? "tag ok" : "tag"),
        node("small", shared ? "Includes this session" : count ? count + (count === 1 ? " session" : " sessions") : "Only you")),
      group("when", node("small", "Updated"), node("span", date(item.updatedAt))),
      controls);
  });
}
function deadline(req) {
  const label = node("span", "", "deadline");
  label.dataset.until = String(req.expiresAt);
  label.title = date(req.expiresAt);
  return label;
}
function tick() {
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
    if (!seconds && dialog.contains(label)) submit.disabled = true;
  }
}
function renderRequests() {
  if (!state.requests.length) {
    return [empty("approvals", "No requests waiting",
      state.caller ? "Requests from this MCP session appear here." : "This window manages keys and activity. Each agent session has its own inbox.")];
  }
  return state.requests.map(req => {
    const save = req.kind === "save";
    return group("item request",
      group("", node("h3", (save ? "Add key" : req.kind === "authentication" ? "Show verification code" : req.operation?.label || "Web search") + " · " + req.alias),
        node("small", services[req.provider] + " · " + req.caller)), deadline(req),
      button("Review", () => review(req)));
  });
}
function renderActivity() {
  $("results").textContent = "";
  if (!state.activity.length) {
    return [empty("activity", "No activity yet", "Key changes, approvals and usage will appear here.")];
  }
  const aliases = new Map(state.items.map(item => [item.id, item.alias]));
  const labels = {
    "code-shown": "Verification code shown", updated: "Details changed", created: "Key added", rotated: "Key replaced", deleted: "Key deleted",
    granted: "Alias shared", revoked: "Alias hidden", approved: "Approved once",
    denied: "Request denied", expired: "Request expired", success: "Action completed", failed: "Action failed",
  };
  const term = search.value.trim().toLowerCase();
  const rows = [];
  for (const entry of state.activity) {
    if (activityItem && activityItem.id !== entry.id) continue;
    const label = labels[entry.action] || entry.action;
    const alias = aliases.get(entry.id) || (entry.id ? "Removed key" : "Request");
    if (![label, alias, entry.caller].some(v => v.toLowerCase().includes(term))) continue;
    rows.push(group("item activity",
      group("identity", node("h3", label), node("small", alias)),
      node("div", entry.caller, "who"), node("small", date(entry.at), "when")));
  }
  $("results").textContent = rows.length + " of " + state.activity.length + " events";
  return rows.length ? rows : [empty("activity", "No matching events", "Try another search.")];
}
const visibilityButtons = new Map();
for (const [id, text] of [["all", "All keys"], ["private", "Private"], ["shared", "Discoverable"]]) {
  const control = button("", () => {
    visibility = id;
    search.value = "";
    render();
  });
  control.append(node("span", text), node("strong"));
  visibilityButtons.set(id, control);
  $("summary").append(control);
}
function render() {
  if (!state) return;
  const name = tab();
  if (name !== previousView) {
    search.value = "";
    visibility = "all";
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
  $("summary").hidden = (!auth && name !== "keys") || !visibleItems.length;
  const shared = visibleItems.filter(item => item.grants.length).length;
  const counts = { all: visibleItems.length, private: visibleItems.length - shared, shared };
  visibilityButtons.get("all").firstChild.textContent = auth ? "All accounts" : "All keys";
  for (const [id, control] of visibilityButtons) {
    control.setAttribute("aria-pressed", String(visibility === id));
    control.lastChild.textContent = counts[id];
  }
  const context = $("context");
  context.hidden = !state.caller && name !== "approvals";
  context.replaceChildren();
  if (state.caller) {
    context.append(node("strong", "MCP session"), node("code", state.caller));
    if (name === "keys") context.append(node("span", "Already saved a key in another host? Share its alias here without entering it again."));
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
  $("reset").hidden = name === "approvals" || (!activityItem && !search.value && visibility === "all" && (name !== "keys" || sort.value === "recent"));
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
  search.placeholder = auth ? "Search accounts" : name === "activity" ? "Search events, aliases or sessions" : "Search aliases, tags or scopes";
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
  fields.replaceChildren();
  search.value = "";
  sort.value = "recent";
  $("workspace").hidden = true;
  document.querySelector(".skip").hidden = true;
  $("notice").hidden = true;
  for (const id of ["list", "results", "context", "description", "key-count", "account-count", "request-count", "notice",
    "title", "form-error", "updated", "storage", "interval", "problem"]) {
    $(id).replaceChildren();
  }
  for (const control of visibilityButtons.values()) control.lastChild.textContent = "";
}

function showLock(data) {
  const first = $("locked").hidden;
  if (first) clearWorkspace();
  $("unavailable").hidden = true;
  document.title = "Locked · Agent Vault";
  const method = data.protection.method === "macos" ? "Touch ID or your Mac login" : "Windows Hello";
  $("unlock").dataset.method = data.protection.method;
  $("unlock-help").textContent = "Use " + method + " to unlock this session for " +
    data.protection.minutes + (data.protection.minutes === 1 ? " minute." : " minutes.") +
    " This also lets you show one verification code in this tab within 60 seconds.";
  $("return-manager").hidden = !data.manager;
  $("locked").hidden = false;
  if (first) {
    $("unlock-error").hidden = true;
    $("unlock").focus();
  }
}

function showUnavailable(message) {
  const first = $("unavailable").hidden;
  if (first) clearWorkspace();
  $("locked").hidden = true;
  $("unavailable").hidden = false;
  document.title = "Unavailable · Agent Vault";
  $("offline-help").textContent = message || "Check that the local Vault is running. If it restarted, reopen Vault from the app or your agent.";
  if (first) $("retry").focus();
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
$("lock").onclick = () => protect("lock");
$("retry").onclick = refresh;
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

async function refresh() {
  if (loading || busy || suspended) return;
  const before = revision;
  loading = true;
  $("retry").disabled = true;
  try {
    const response = await localFetch("/api/vault", { cache: "no-store", signal: AbortSignal.timeout(10000) });
    const data = await response.json();
    if (before !== revision) return;
    if (!response.ok) return showUnavailable(errors.get(data.error));
    if (data.protection.locked || (data.protection.expiresAt && data.protection.expiresAt <= Date.now())) return showLock(data);
    const returning = !$("locked").hidden || !$("unavailable").hidden;
    $("unavailable").hidden = true;
    $("locked").hidden = true;
    $("workspace").hidden = false;
    document.querySelector(".skip").hidden = false;
    $("lock").hidden = $("interval").hidden = !data.protection.method;
    const changed = !state || JSON.stringify(state) !== JSON.stringify(data);
    state = data;
    if (display && !data.items.some(item => item.id === display.id && item.updatedAt === display.revision)) { hideDisplay(); dialog.close(); }
    if (dialog.open && pendingId && !data.requests.some(req => req.id === pendingId)) {
      dialog.close();
      notify("This request is no longer pending.");
    }
    if (dialog.open && pendingId) {
      const req = data.requests.find(r => r.id === pendingId);
      if (req && (!req.available || !data.status.available)) {
        submit.disabled = true;
        $("form-error").hidden = false;
        $("form-error").textContent = "Storage or access changed. Close and review this request again.";
      }
    }
    $("problem").hidden = state.status.available && !lockError;
    $("problem").textContent = lockError || (state.status.available ? ""
      : storage() + " is unavailable. Unlock or enable it, then refresh to add or use a key.");
    $("updated").textContent = "Updated " + new Date().toLocaleTimeString();
    if (changed) render();
    if (returning) $("main").focus();
  } catch {
    if (before !== revision) return;
    showUnavailable();
  } finally {
    loading = false;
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

function openDialog(title, label, action, content, { danger = false, requestId, cancel = "Cancel" } = {}) {
  $("notice").hidden = true;
  pendingId = requestId;
  dialogAction = action;
  $("title").textContent = title;
  $("form-error").hidden = true;
  fields.replaceChildren(...content);
  $("cancel").textContent = cancel;
  submit.textContent = label;
  submit.disabled = false;
  submit.hidden = !action;
  const req = requestId && state.requests.find(r => r.id === requestId);
  if (req) fields.prepend(deadline(req));
  tick();
  if (!state) return;
  submit.className = danger ? "danger" : "primary";
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
  const focus = fields.querySelector("input:not(:disabled)") || $("cancel");
  focus.focus();
}
const kinds = { "api-key": "API key", pat: "Personal access token", token: "Access token" };
function keyDetails(item, expanded = false) {
  const data = item?.details;
  const section = node("details", null, "key-details");
  section.open = expanded || !!data?.expiresOn;
  section.append(node("summary", "Key details · optional"),
    node("small", "Local labels only. Never paste secrets here. Scopes describe the provider’s permissions and do not grant access."));
  function input(label, field, value) {
    const wrap = node("label", label);
    field.value = value || "";
    field.autocomplete = "off";
    wrap.append(field);
    section.append(wrap);
    return field;
  }
  const select = node("select");
  for (const [id, name] of Object.entries(kinds)) select.add(new Option(name, id));
  const kind = input("Key type", select, data?.kind || "api-key");
  const expires = input("Block use from (UTC)", node("input"), data?.expiresOn);
  expires.type = "date";
  const tags = input("Tags", node("input"), data?.tags.join(", "));
  tags.placeholder = "work, production";
  const scopes = input("Permission scopes", node("input"), data?.scopes.join(", "));
  scopes.placeholder = "read:docs, write:issues";
  section.append(node("small", "Separate tags and scopes with commas. Up to 12 each, 48 characters per label."));
  const values = field => [...new Set(field.value.split(",").map(v => v.trim()).filter(Boolean))];
  return { section, read: () => ({ kind: kind.value, expiresOn: expires.value || undefined,
    tags: values(tags), scopes: values(scopes) }) };
}
function editDetails(item) {
  const details = keyDetails(item, true);
  openDialog("Edit key details", "Save details", () =>
    change("details", { id: item.id, revision: item.updatedAt, details: details.read() }, "Key details updated."),
    [pairs({ Alias: item.alias, Service: services[item.provider] }), details.section,
      node("small", "Pending approvals for this key will need to be requested again.")]);
}
function keyDialog(item, request) {
  const content = [];
  const alias = node("input");
  alias.type = "text";
  alias.setAttribute("aria-label", "Alias");
  alias.required = true;
  alias.placeholder = "Company search";
  alias.maxLength = 96;
  alias.autocomplete = "off";
  const provider = node("select");
  for (const [id, name] of Object.entries(services)) if (id !== "totp") provider.add(new Option(name, id));
  const key = node("input", null, "key-entry");
  key.type = "password";
  key.setAttribute("aria-label", item ? "New API key" : "API key");
  key.autocomplete = "new-password";
  key.spellcheck = false;
  key.required = true;
  if (item) {
    content.push(pairs({ Alias: item.alias, Service: services[item.provider] }),
      node("p", "This replaces the stored key. Existing alias visibility stays the same."));
  } else {
    if (request) {
      content.push(pairs({ Session: request.caller, Service: services[request.provider], Expires: date(request.expiresAt) }));
      alias.value = request.alias;
    }
    const aliasLabel = node("label", "Alias");
    aliasLabel.append(alias, node("small", "Use a recognizable name. Never put a key here."));
    content.push(aliasLabel);
    if (!request) {
      const serviceLabel = node("label", "Service");
      const hint = node("small");
      hint.setAttribute("aria-live", "polite");
      const describe = () => {
        hint.textContent = provider.value === "generic"
          ? "Store the key and optionally share its alias. No agent actions."
          : "Enables Brave Search requests. Each query needs your approval.";
      };
      provider.onchange = describe;
      describe();
      serviceLabel.append(provider, hint);
      content.push(serviceLabel);
    }
  }
  const passwordLabel = node("label", item ? "New API key" : "API key");
  passwordLabel.append(key, node("small", "Saved in " + storage() + ". Vault sends no key values to agents."));
  const details = keyDetails(item);
  content.push(passwordLabel, details.section);
  const share = node("input");
  share.type = "checkbox";
  if (request) {
    share.onchange = () => { submit.textContent = share.checked ? "Save & share alias" : "Save privately"; };
    const checkbox = node("label", null, "check");
    checkbox.append(share, node("span", "Let this session find the alias and service. This does not authorize use."));
    content.push(checkbox, denyButton(request));
  }
  const save = () => {
    // Clear the field even if the request fails or the local service goes away.
    const value = key.value;
    key.value = "";
    if (item) return change("rotate", { id: item.id, value, details: details.read() }, "Key replaced.");
    const body = { alias: alias.value.trim(), provider: request ? request.provider : provider.value, value, details: details.read() };
    if (request) {
      body.requestId = request.id;
      body.share = share.checked;
    }
    return change("create", body, share.checked ? "Key saved. This session can find its alias." : "Key saved privately.");
  };
  openDialog(item ? "Replace key" : "Add key", item ? "Replace key" : "Save privately", save, content, { requestId: request?.id });
  if (request) key.focus();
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
    (!request || (request.available && request.caller === state.caller && item.grants.includes(state.caller)));
  const recent = firstDisplay && Date.now() < firstDisplay.until;
  const hint = node("p", recent ? "You just unlocked Vault. Show codes for up to 90 seconds without another device check."
    : "Verify on your device to show codes for up to 90 seconds.");
  hint.id = "display-hint";
  const content = [
    pairs({ Account: item?.alias || request?.alias, ...(request ? { Session: request.caller } : {}) }),
    active ? hint : node("p", "This account is unavailable. Check the device and alias permissions."),
    node("small", "Only continue if you started this sign-in. Enter the code directly in the trusted app or website."),
  ];
  if (request) content.push(denyButton(request));
  openDialog(request ? "Review sign-in request" : "Show verification code?", recent ? "Show code" : "Verify and show",
    active ? () => reveal(item, request) : null, content, { requestId: request?.id });
}

function manage(item) {
  const auth = item.provider === "totp";
  const { id, grants } = item;
  const last = state.activity.find(event => event.id === item.id && event.action === "success");
  const content = [
    pairs({ Alias: item.alias, Service: services[item.provider], Updated: date(item.updatedAt),
      "Last use": last ? date(last.at) : "No recent record" }),
    pairs({ Type: kinds[item.details?.kind || "api-key"], "Block from": item.details?.expiresOn || "No expiry set",
      Tags: item.details?.tags.join(", ") || "—", Scopes: item.details?.scopes.join(", ") || "—" }),
    button("Edit details", () => editDetails(item)),
    node("h3", "Alias visibility · " + (grants.length ? grants.length + (grants.length === 1 ? " session" : " sessions") : "Private")),
    node("p", "Shared sessions can find this alias and service until they close or you revoke visibility. Actions require separate approval."),
  ];
  if (auth) content.splice(1, 2, node("small", "Only you can see verification codes. Keep backup codes from your service in a safe place."));
  for (const caller of grants) {
    content.push(group("line", node("span", caller, "caller"), button("Revoke", () =>
      change("revoke", { id, caller }, "This session can no longer find the alias."))));
  }
  const caller = state.caller;
  if (caller && !grants.includes(caller)) {
    content.push(group("line", node("span", caller, "caller"), button("Share alias", () =>
      change("grant", { id, caller }, "This session can now find the alias."))));
  }
  if (!caller) content.push(node("small", "To share an alias, open Vault from the agent’s MCP session."));
  const remove = () => openDialog(auth ? "Delete account?" : "Delete key?", auth ? "Delete account" : "Delete key", () =>
    change("delete", { id }, "Key deleted."), [
      pairs({ Alias: item.alias, Service: services[item.provider] }),
      node("p", auth ? "Confirm you have another way to sign in first. This removes the local setup key and does not disable two-factor authentication at the service." : "This removes the local key and its visibility grants. It cannot be undone. The key remains active at the provider."),
    ], { danger: true });
  const history = button("View activity", () => {
    dialog.close();
    activityItem = { id, alias: item.alias };
    location.hash = "activity";
    render();
    search.focus();
  });
  content.push(history);
  const replace = auth ? button("Replace setup key", () => accountDialog(item)) : button("Replace key", () => keyDialog(item));
  const del = button(auth ? "Delete account" : "Delete key", remove, "danger");
  replace.disabled = del.disabled = !state.status.available;
  content.push(group("line", replace, del));
  openDialog(auth ? "Manage account" : "Manage key", "", null, content, { cancel: "Done" });
}
function denyButton(req) {
  return button("Deny request", () => change("deny", { requestId: req.id }, "Request denied."), "danger");
}
function review(req) {
  if (req.kind === "authentication") return reviewCode(state.items.find(item => item.id === req.itemId), req);
  if (req.kind === "save" && state.status.available) return keyDialog(null, req);
  const operation = req.operation || (req.provider === "brave-search"
    ? { id: "web-search", destination: "api.search.brave.com" } : null);
  const active = state.status.available && req.kind === "access" && operation?.id === "web-search"
    && operation.destination && req.available !== false && state.caller === req.caller
    && state.items.some(item => item.id === req.itemId && item.grants.includes(req.caller));
  const content = [pairs({
    Session: req.caller, Alias: req.alias, Service: services[req.provider], Expires: date(req.expiresAt),
  })];
  if (active) {
    content.push(node("h3", "Exact query"), node("div", req.query, "request-note"),
      node("p", "Vault will send this query and the stored key to " + operation.destination +
        " once. Only search results return to this session."));
  } else {
    content.push(node("p", "The key or this session is unavailable. Check storage and alias visibility, then review again.", "warning"));
  }
  content.push(denyButton(req));
  const service = services[req.provider] || req.provider;
  openDialog(active ? "Allow " + service + "?" : "Review request", "Allow once",
    active ? () => change("approve", { requestId: req.id }, "Approved one " + service + " request.") : null,
    content, { requestId: req.id });
}

editor.onsubmit = event => {
  event.preventDefault();
  if (!busy && !submit.disabled) dialogAction?.();
};
dialog.oncancel = event => { if (busy) event.preventDefault(); };
dialog.onclose = () => {
  if (dialog.open) return;
  hideDisplay();
  pendingId = undefined;
  dialogAction = undefined;
  editor.reset();
  fields.replaceChildren();
};
window.addEventListener("pagehide", () => {
  suspended = true;
  revision++;
  if (state?.protection.method) showLock(state);
  else clearWorkspace();
});
window.addEventListener("pageshow", () => { suspended = false; void refresh(); });
document.addEventListener("visibilitychange", () => {
  if (document.hidden) forgetUnlock();
  if (document.hidden && display) { hideDisplay(); dialog.close(); }
  if (!document.hidden) { tick(); void refresh(); }
});
$("cancel").onclick = () => dialog.close();
$("add-account").onclick = () => accountDialog();
$("add").onclick = () => keyDialog();
$("clear").onclick = () => openDialog("Clear activity?", "Confirm clear", () =>
  change("clear", {}, "Activity cleared."), [node("p", "This deletes the local activity history. Keys and visibility grants stay in place.")],
  { danger: true });
$("refresh").onclick = refresh;
$("reset").onclick = () => {
  search.value = "";
  visibility = "all";
  sort.value = "recent";
  activityItem = undefined;
  render();
  search.focus();
};
sort.onchange = search.oninput = render;
setInterval(tick, 1000);
window.addEventListener("hashchange", render);
window.addEventListener("focus", refresh);
void refresh();
setInterval(() => { if (!document.hidden) void refresh(); }, 2000);
