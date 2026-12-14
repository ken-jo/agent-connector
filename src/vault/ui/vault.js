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
  approvals: ["Approvals", "Review requests to save a key or authorize one Brave search."],
  activity: ["Activity", "Review local key changes, sharing decisions and search outcomes."],
};
const services = { generic: "Storage only", "brave-search": "Brave Search" };
const backends = {
  keychain: "macOS Keychain",
  "secret-service": "Linux Secret Service",
  "credential-manager": "Windows Credential Manager",
};
const errors = new Map(Object.entries({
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
  return ["#approvals", "#activity"].includes(location.hash) ? location.hash.slice(1) : "keys";
}
function empty(name, heading, detail) {
  return group("empty", icon(name), node("h2", heading), node("p", detail));
}
function identity(title, service) {
  return group("line identity", icon("keys"),
    group("", node("h3", title), node("small", services[service])));
}
function renderKeys() {
  const term = search.value.normalize("NFKC").trim().toLowerCase();
  const filtered = state.items.filter(item => {
    const kind = item.grants.length ? "shared" : "private";
    return (visibility === "all" || visibility === kind)
      && [item.alias, item.provider, services[item.provider], kinds[item.details?.kind || "api-key"], item.details?.kind || "", ...item.details?.tags || [], ...item.details?.scopes || []].some(v => v.normalize("NFKC").toLowerCase().includes(term));
  });
  filtered.sort((a, b) => {
    if (sort.value === "recent") return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
    if (sort.value === "service" && a.provider !== b.provider) return services[a.provider].localeCompare(services[b.provider]);
    return a.alias.localeCompare(b.alias);
  });
  $("results").textContent = filtered.length + " of " + state.items.length + " keys";
  if (!state.items.length) {
    return [empty("keys", "Keep your first key here",
      "Use Add key to enter an API key in this window. Only aliases you choose to share appear in agent searches.")];
  }
  if (!filtered.length) {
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
      state.caller ? "Requests from this MCP session appear here." : "You can still manage saved keys and review past decisions here.")];
  }
  return state.requests.map(req => {
    const save = req.kind === "save";
    return group("item request",
      group("", node("h3", (save ? "Add key · " : "Brave web search · ") + req.alias),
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
    updated: "Details changed", created: "Key added", rotated: "Key replaced", deleted: "Key deleted",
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
  $("summary").hidden = name !== "keys" || !state.items.length;
  const shared = state.items.filter(item => item.grants.length).length;
  const counts = { all: state.items.length, private: state.items.length - shared, shared };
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
  const showKeys = name === "keys" && state.items.length > 0;
  sort.hidden = !showKeys;
  $("results").hidden = name === "approvals" || (name === "keys" && !showKeys) || (name === "activity" && !state.activity.length);
  $("reset").hidden = name === "approvals" || (!activityItem && !search.value && visibility === "all" && (name !== "keys" || sort.value === "recent"));
  previousView = name;
  document.querySelectorAll("nav a").forEach(a => {
    if (a.hash === "#" + name) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  });
  $("manager").hidden = !state.manager;
  $("key-count").textContent = state.items.length;
  $("request-count").textContent = state.requests.length;
  $("request-count").classList.toggle("pending", state.requests.length > 0);
  $("add").disabled = !state.status.available;
  $("storage").textContent = storage() + (state.status.available ? "" : " unavailable");
  search.parentElement.hidden = $("results").hidden;
  search.placeholder = name === "activity" ? "Search events, aliases or sessions" : "Search aliases, tags or scopes";
  search.setAttribute("aria-label", search.placeholder);
  $("clear").hidden = name !== "activity" || !state.activity.length || !!activityItem || !!search.value;
  const activeButton = $("list").contains(document.activeElement) ? document.activeElement.getAttribute("aria-label") : null;
  $("list").replaceChildren(...(name === "keys" ? renderKeys() : name === "approvals" ? renderRequests() : renderActivity()));
  if (activeButton) {
    const current = Array.from($("list").querySelectorAll("button")).find(b => b.getAttribute("aria-label") === activeButton);
    (current || $("main")).focus({preventScroll: true});
  }
  tick();
}

async function refresh() {
  if (loading || busy) return;
  const before = revision;
  loading = true;
  try {
    const response = await localFetch("/api/vault", { cache: "no-store" });
    if (!response.ok) throw new Error();
    const data = await response.json();
    if (before !== revision) return;
    const changed = !state || JSON.stringify(state) !== JSON.stringify(data);
    state = data;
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
    $("problem").hidden = state.status.available;
    $("problem").textContent = state.status.available ? ""
      : storage() + " is unavailable. Unlock or enable it, then refresh to add or use a key.";
    $("updated").textContent = "Updated " + new Date().toLocaleTimeString();
    if (changed) render();
  } catch {
    if (before !== revision) return;
    state = undefined;
    if (dialog.open) dialog.close();
    $("add").disabled = true;
    $("problem").textContent = "Unable to reach this vault. Reopen it from the local launcher and refresh.";
    $("problem").hidden = false;
    $("list").replaceChildren();
    $("key-count").textContent = $("request-count").textContent = "–";
    $("clear").hidden = true;
    $("storage").textContent = "Vault unavailable";
    $("description").textContent = "";
    activityItem = undefined;
    $("updated").textContent = "";
    for (const id of ["context", "summary", "results", "reset", "sort"]) $(id).hidden = true;
    search.parentElement.hidden = true;
  } finally {
    loading = false;
    if (before !== revision && !busy) void refresh();
  }
}

async function change(op, body, message) {
  if (busy) return;
  busy = true;
  revision++;
  for (const el of editor.elements) el.disabled = true;
  $("form-error").hidden = true;
  let error = "Unable to confirm the change. Refresh to check its status.";
  try {
    const response = await localFetch("/api/vault/" + op, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const data = await response.json();
    if (!response.ok || !data.ok) {
      error = errors.get(data.error) || "The change was not accepted. Review your selection and try again.";
      throw new Error();
    }
    pendingId = undefined;
    dialog.close();
    notify(message);
  } catch {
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
  for (const [id, name] of Object.entries(services)) provider.add(new Option(name, id));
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

function manage(item) {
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
  const remove = () => openDialog("Delete key?", "Delete key", () =>
    change("delete", { id }, "Key deleted."), [
      pairs({ Alias: item.alias, Service: services[item.provider] }),
      node("p", "This removes the local key and its visibility grants. It cannot be undone. The key remains active at the provider."),
    ], { danger: true });
  const history = button("View activity", () => {
    dialog.close();
    activityItem = { id, alias: item.alias };
    location.hash = "activity";
    render();
    search.focus();
  });
  content.push(history);
  const replace = button("Replace key", () => keyDialog(item));
  const del = button("Delete key", remove, "danger");
  replace.disabled = del.disabled = !state.status.available;
  content.push(group("line", replace, del));
  openDialog("Manage key", "", null, content, { cancel: "Done" });
}
function denyButton(req) {
  return button("Deny request", () => change("deny", { requestId: req.id }, "Request denied."), "danger");
}
function review(req) {
  if (req.kind === "save" && state.status.available) return keyDialog(null, req);
  const active = state.status.available && req.kind === "access" && req.provider === "brave-search"
    && req.available !== false && state.caller === req.caller
    && state.items.some(item => item.id === req.itemId && item.grants.includes(req.caller));
  const content = [pairs({
    Session: req.caller, Alias: req.alias, Service: services[req.provider], Expires: date(req.expiresAt),
  })];
  if (active) {
    content.push(node("h3", "Exact query"), node("div", req.query, "request-note"),
      node("p", "Approve one web search. Vault will send this query and the stored key to api.search.brave.com. Search results will return to this session."));
  } else {
    content.push(node("p", "The key or this session is unavailable. Check storage and alias visibility, then review again.", "warning"));
  }
  content.push(denyButton(req));
  openDialog(active ? "Allow Brave Search?" : "Review request", "Allow once",
    active ? () => change("approve", { requestId: req.id }, "Approved one Brave Search request.") : null,
    content, { requestId: req.id });
}

editor.onsubmit = event => {
  event.preventDefault();
  if (!busy && !submit.disabled) dialogAction?.();
};
dialog.oncancel = event => { if (busy) event.preventDefault(); };
dialog.onclose = () => {
  if (dialog.open) return;
  pendingId = undefined;
  dialogAction = undefined;
  editor.reset();
  fields.replaceChildren();
};
window.addEventListener("pagehide", () => editor.reset());
$("cancel").onclick = () => dialog.close();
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
setInterval(() => { if (!document.hidden) tick(); }, 1000);
window.addEventListener("hashchange", render);
window.addEventListener("focus", refresh);
void refresh();
setInterval(() => { if (!document.hidden) void refresh(); }, 2000);
