"use strict";

// Build text nodes for all data from local configuration and host logs.
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.flat().filter(x => x !== null && x !== undefined));
  return node;
}
const div = (className, ...nodes) => el("div", { className }, ...nodes);
const text = value => el("p", {}, value);
const note = value => el("small", {}, value);
const bold = value => el("strong", {}, value);
const mono = value => el("code", {}, value);
const tag = (value, kind = "") => el("span", { className: "tag " + kind }, value);
const link = (href, label, className = "") => el("a", { href, className }, label);
const action = (label, onclick, className = "") => el("button", { type: "button", onclick, className }, label);
const split = (...nodes) => div("split", ...nodes);
const cluster = (...nodes) => div("cluster", ...nodes);
const stack = (...nodes) => div("stack tight", ...nodes);
const empty = (label, hint) => div("empty", el("h3", {}, label), text(hint));
const box = (title, ...nodes) => el("section", { className: "box stack" },
  typeof title === "string" ? el("h2", {}, title) : title, ...nodes);
const title = (label, description) => div("heading", el("h1", {}, label), text(description));
const disclosure = (label, ...nodes) => el("details", {}, el("summary", {}, label), ...nodes);
const field = (label, control, className = "") => el("label", { className: "field " + className }, label, control);
const num = number => number.toLocaleString();
const time = ms => new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const scopeName = scope => scope === "project" ? "Project" : "User";
const surfaces = ["servers", "skills", "hooks"];
const paths = {
  overview: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  agents: "M3 5h18v13H3zM8 21h8M12 18v3M7 9l3 3-3 3M13 15h3",
  servers: "M3 3h18v7H3zM3 14h18v7H3zM7 6.5h1M7 17.5h1",
  skills: "M12 2l3 7 7 3-7 3-3 7-3-7-7-3 7-3z",
  hooks: "M6 7v10M18 7v1a4 4 0 0 1-4 4h-4a4 4 0 0 0-4 4M6 7a2 2 0 1 1 0-4 2 2 0 0 1 0 4M18 7a2 2 0 1 1 0-4 2 2 0 0 1 0 4M6 21a2 2 0 1 1 0-4 2 2 0 0 1 0 4",
  vault: "M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3M12 14v3",
  health: "M2 12h5l3-8 4 16 3-8h5",
  usage: "M3 3v18h18M7 16l4-5 3 2 6-8",
  leaderboard: "M3 20V10h6v10M9 20V4h6v16M15 20v-7h6v7zM2 20h20",
  settings: "M3 6h8m4 0h6M3 12h3m4 0h11M3 18h10m4 0h4M11 4h4v4h-4zM6 10h4v4H6zM13 16h4v4h-4z",
  exit: "M6 18 18 6M6 6h12v12",
  refresh: "M20 11a8 8 0 1 0-2 7M20 4v7h-7",
};
function svg(name, attrs) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", name);
  for (const [key, val] of Object.entries(attrs)) node.setAttribute(key, val);
  return node;
}
function icon(id) {
  const node = svg("svg", { viewBox: "0 0 24 24", class: "icon " + id, fill: "none",
    "aria-hidden": "true", stroke: "currentColor", "stroke-width": 1.7, "stroke-linejoin": "round", "stroke-linecap": "round" });
  node.append(svg("path", { d: paths[id] }));
  return node;
}
function table(columns, rows) {
  return div("table-wrap", el("table", {},
    el("thead", {}, el("tr", {}, columns.map(label => el("th", { scope: "col" }, label)))),
    el("tbody", {}, rows.map(cells => el("tr", {}, cells.map((content, i) => {
      const cell = el("td", {}, content);
      cell.dataset.label = columns[i];
      return cell;
    }))))));
}
function select(options, value, onchange) {
  const node = el("select", { onchange }, options.map(([key, label]) => el("option", { value: key }, label)));
  node.value = value;
  return node;
}

const titles = {
  overview: "Overview", agents: "Agents", servers: "MCP Servers", skills: "Skills", hooks: "Hooks",
  health: "Health", vault: "Agent Vault", usage: "Usage", leaderboard: "Leaderboard", settings: "Settings"
};
const sections = {
  Workspace: ["overview", "agents", "servers", "skills", "hooks", "health"],
  Analytics: ["usage", "leaderboard"], Local: ["vault", "settings"]
};
const main = document.querySelector("main");
const refresh = document.querySelector("#refresh");
const stamp = document.querySelector("#time");
const scopeLabel = document.querySelector("#scope");
const nav = document.querySelector("nav");
for (const [label, pages] of Object.entries(sections)) {
  nav.append(div("nav-title", label));
  for (const page of pages) {
    const vault = page === "vault";
    const anchor = link(vault ? "/vault" : "#" + page, titles[page], "nav-link");
    anchor.prepend(icon(page));
    if (vault) anchor.append(icon("exit"));
    nav.append(anchor);
  }
}
let settings, snapshot, usage;
let days = 7, usageHost = "", group = "platform", page = "overview", detailId = "";
let hostNames = new Map();
let version = 0;
const filtersByPage = new Map();
let comparison = "";
const hostName = id => hostNames.get(id) ?? id;
const hostLink = id => snapshot.hosts.some(host => host.id === id)
  ? link("#agents/" + encodeURIComponent(id), hostName(id))
  : bold(hostName(id));
const matchesHost = (entry, host) => entry.host === host.id && entry.scope === host.scope;
const scopeText = () => settings.project ? "User + " + settings.project : "User scope";
const countHosts = () => new Set(snapshot.hosts.map(host => host.id)).size;

async function api(path, data) {
  const response = await localFetch("/api/" + path, data ? {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data)
  } : {});
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    if (error.error === "launch-reused") {
      throw new Error("This private link was opened more than once, so its session has ended. Reopen Harness Manager. If you opened it only once, another program on this computer may have read the link.");
    }
    if (error.error === "invalid-session" || error.error === "invalid-launch") throw new Error("Reopen Harness Manager from the local launcher.");
    throw new Error(error.error || "Reopen Harness Manager from the local CLI.");
  }
  return response.json();
}

function stat(label, value, glyph, hint, href) {
  const panel = el(href ? "a" : "div", { className: "box stat" },
    div("stat-label", icon(glyph), label), div("stat-value", value), note(hint));
  if (href) { panel.href = href; panel.append(icon("exit")); }
  return panel;
}

function networkMark() {
  const diagram = svg("svg", { viewBox: "0 0 350 204", class: "network-mark", "aria-hidden": "true" });
  for (const angle of [-18, 18]) {
    diagram.append(svg("ellipse", { cx: 175, cy: 102, rx: 157, ry: 68, transform: "rotate(" + angle + " 175 102)",
      stroke: "currentColor", "stroke-dasharray": "2 5", fill: "none" }));
  }
  for (const [x, y] of [[44, 40], [20, 102], [44, 164], [306, 40], [330, 102], [306, 164]]) {
    const offset = x < 175 ? -74 : 74;
    diagram.append(svg("path", { d: "M175 102 C" + (175 + offset) + " 102 " + (x - offset) + " " + y + " " + x + " " + y,
      stroke: "currentColor", "stroke-width": 1.5, fill: "none" }));
    diagram.append(svg("circle", { cx: x, cy: y, r: 7, fill: "var(--wash)", stroke: "currentColor" }));
    diagram.append(svg("circle", { cx: x, cy: y, r: 2.5, fill: "currentColor" }));
  }
  const center = document.querySelector(".mark").cloneNode(true);
  for (const [attr, value] of Object.entries({ x: 143, y: 70, width: 64, height: 64, class: "core" })) center.setAttribute(attr, value);
  diagram.append(center);
  return diagram;
}

function welcome() {
  return [
    el("section", { className: "box stack intro" }, networkMark(), div("eyebrow", "Harness Manager · Overview"),
      el("h1", {}, "See what’s", el("br"), el("em", {}, "connected.")),
      text("Review MCP servers, skills and hooks across your agents. This read-only scan leaves host settings untouched."),
      cluster(action("Scan this computer", scan, "primary"), link("#settings", "Choose scope", "button")),
      note(scopeText() + (settings.exclude.length ? " · " + settings.exclude.length + (settings.exclude.length === 1 ? " host excluded" : " hosts excluded") : " · No exclusions"))),
    div("grid", box(cluster(icon("vault"), el("h2", {}, "Agent Vault")), text("Store keys privately and manage which sessions can find them."), link("/vault", "Open Vault ↗")),
      box(cluster(icon("usage"), el("h2", {}, "Token usage")), text("Compare tokens and reported costs by host, model or project."), link("#usage", "View usage →")))];
}

function issueList(issues, limit = issues.length) {
  if (!issues.length) return empty("No findings", "Only the available configuration checks are included. Tool execution is unverified.");
  const levels = { error: ["Error", "bad"], warn: ["Warning", "warn"], info: ["Info", "accent"] };
  return el("ul", { className: "list" }, issues.slice(0, limit).map(issue =>
    el("li", {}, stack(cluster(tag(...levels[issue.severity]), hostLink(issue.host), note(scopeName(issue.scope))),
      bold(issue.message), text(issue.advice)))));
}
function sortedIssues(issues) {
  const levels = ["error", "warn", "info"];
  return [...issues].sort((a, b) => levels.indexOf(a.severity) - levels.indexOf(b.severity));
}
function overview() {
  const issues = sortedIssues(snapshot.issues);
  const warnings = issues.filter(i => i.severity !== "info");
  const hosts = [...new Set(snapshot.hosts.map(host => host.id))];
  const counts = hosts.map(id => ({ id, count: snapshot.servers.filter(s => s.host === id).length }))
    .sort((a,b) => b.count - a.count);
  const top = counts[0]?.count || 1;
  return [title("Overview", "Local configuration snapshot. Tool execution has not been tested."),
    div("grid stats", stat("Agents", num(countHosts()), "agents", "Distinct hosts", "#agents"),
      ...surfaces.map(key => stat(titles[key], num(snapshot[key].length), key, "Listed entries", "#" + key))),
    div("grid",
      box(split(el("h2", {}, "Needs attention"), tag(num(warnings.length), warnings.length ? "warn" : "ok")),
        warnings.length ? issueList(warnings, 3) : empty("No warnings or errors", issues.length ? "See Health for informational findings." : "Only inspected settings are included."), link("#health", "Review all findings →")),
      box("MCP registrations by host", hosts.length
        ? el("ul", { className: "list" }, counts.slice(0, 7).map(({ id, count }) => el("li", {}, stack(split(hostLink(id), mono(num(count))),
            el("progress", { max: top, value: count, ariaLabel: hostName(id) + " listed registrations" })))))
        : empty("No agents detected", "Check the selected scope or choose a project in Settings."),
        link("#servers", "Compare servers →"))),
    div("grid", box("Token usage", usage?.groups.platform.length
      ? text(num(usage.total.total) + " tokens · " + (usageHost ? hostName(usageHost) : "All hosts") + " · " + days + " days")
      : text("Open the report to read host logs and cached usage."), link("#usage", "View usage →")),
      box("Agent Vault", text("Manage private service connections on this device."), link("/vault", "Open Vault ↗")))];
}

const surfaceStates = {
  read: ["Inspected", "ok"], missing: ["No file", ""], error: ["Unreadable", "warn"],
  unsupported: ["Unsupported", ""], unknown: ["Not inspected", ""]
};
function surfaceCount(host, key) {
  const state = host.surfaces[key];
  const count = snapshot[key].filter(row => matchesHost(row, host)).length;
  if (state === "read") return num(count);
  if (!count) return tag(...surfaceStates[state]);
  return stack(num(count) + " listed", tag(...surfaceStates[state]));
}
function scopeOptions() {
  return [["", "All scopes"], ["user", "User"], ...(settings.project ? [["project", "Project"]] : [])];
}
function filterable(label, filters, draw) {
  const output = div("stack");
  const saved = filtersByPage.get(page);
  const search = el("input", { type: "search", placeholder: label, value: saved?.text || "", oninput: update });
  const controls = filters.map(([, options], i) => {
    const value = saved?.values[i];
    return select(options, options.some(([id]) => id === value) ? value : "", update);
  });
  const reset = action("Reset", () => {
    search.value = "";
    for (const input of controls) input.value = "";
    update();
    search.focus();
  });
  function update() {
    const query = search.value.trim().toLowerCase();
    const match = (...terms) => terms.some(term => String(term).toLowerCase().includes(query));
    const values = controls.map(input => input.value);
    filtersByPage.set(page, { text: search.value, values });
    reset.hidden = !search.value && !values.some(Boolean);
    output.replaceChildren(...draw(match, ...values));
  }
  update();
  return [div("filters", field("Search", search, "search"),
    controls.map((input, i) => field(filters[i][0], input)), reset), output];
}
function agents() {
  return [title("Agents", "Each row describes a detected host in one scope. Counts show entries we could inspect."),
    box("Detected hosts", ...filterable("Search by host", [["Scope", scopeOptions()]], (match, scope) => {
      const hosts = snapshot.hosts.filter(h => (!scope || h.scope === scope) && match(h.name, h.id));
      return [hosts.length ? table(["Host", "Scope", "MCP", "Skills", "Hooks", "Findings"], hosts.map(h =>
        [hostLink(h.id), scopeName(h.scope), ...surfaces.map(key => surfaceCount(h, key)),
          num(snapshot.issues.filter(issue => matchesHost(issue, h)).length)]))
        : empty("No matching hosts", "Check the filters and scope in Settings.")];
    }))];
}
function entryLabel(key, row) {
  if (key === "servers" && page === "servers") {
    const pick = action(row.name, () => {
      const select = document.querySelector("#comparison select");
      select.value = row.name;
      select.dispatchEvent(new Event("change"));
      select.focus({ preventScroll: true });
      document.getElementById("comparison").scrollIntoView({ block: "start" });
    }, "compare");
    pick.title = "Compare this server across hosts";
    return row.conflict ? stack(pick, tag("Settings differ", "warn")) : pick;
  }
  if (row.conflict) return stack(row.name, tag("Settings differ", "warn"));
  if (key === "skills" && (row.host === "lm-studio" || row.host === "claude-desktop")) {
    return stack(row.name, tag("Export · verify import", "warn"));
  }
  return row.name;
}
function editServer(row) {
  const { id, enabled } = row.edit;
  const verb = enabled ? "Disable" : "Enable";
  const prompt = el("dialog", { className: "server-change" });
  prompt.setAttribute("aria-labelledby", "change-title");
  const status = el("p", { role: "alert", hidden: true });
  const cancel = action("Cancel", () => prompt.close());
  const apply = action("Apply change", async () => {
    apply.disabled = cancel.disabled = true;
    try {
      await api("server-toggle", { id });
      prompt.close();
      await scan();
      const message = div("notice", row.name + (enabled ? " disabled" : " enabled") + " in " + hostName(row.host) + ". Reload the host to pick up changes.");
      message.setAttribute("role", "status");
      main.prepend(message);
    } catch (error) {
      status.textContent = error.message;
      status.hidden = cancel.disabled = false;
    }
  }, "primary");
  prompt.append(stack(div("eyebrow", hostName(row.host) + " · " + scopeName(row.scope) + " scope"),
    el("h2", { id: "change-title" }, verb + " " + row.name + "?"), mono(row.source),
    cluster(tag(enabled ? "Enabled" : "Disabled"), "→", tag(enabled ? "Disabled" : "Enabled", "accent")),
    text(enabled ? "This changes the host configuration. A running server may remain active until the host reloads."
      : "The host may start this server with its configured permissions. Enable only servers you trust."),
    status, split(cancel, apply)));
  prompt.oncancel = event => { if (cancel.disabled) event.preventDefault(); };
  prompt.onclose = () => prompt.remove();
  document.body.append(prompt);
  prompt.showModal();
  cancel.focus();
}

function serverSetting(row) {
  if (!row.edit) return note("View only");
  const control = action(row.edit.enabled ? "Disable" : "Enable", () => editServer(row));
  control.setAttribute("aria-label", control.textContent + " " + row.name + " in " + hostName(row.host) + " · " + scopeName(row.scope));
  return cluster(tag(row.edit.enabled ? "Enabled" : "Disabled", row.edit.enabled ? "ok" : ""), control);
}

function registrationTable(key, rows, detail = false) {
  const isServer = key === "servers";
  return table([titles[key], ...(detail ? [] : ["Host", "Scope"]), ...(isServer ? ["Transport", "Setting"] : []), "Ownership", "Source"],
    rows.map(row => [entryLabel(key, row),
      ...(detail ? [] : [hostLink(row.host), scopeName(row.scope)]), ...(isServer ? [row.transport, serverSetting(row)] : []),
      row.managed ? tag("Managed", "accent") : tag("Unverified"), mono(row.source)]));
}
function agentDetail() {
  const hosts = snapshot.hosts.filter(h => h.id === detailId);
  if (!hosts.length) return [link("#agents", "← Agents"), empty("Agent unavailable", "Check your project and excluded hosts.")];
  const viewUsage = action("Host usage →", () => {
    usageHost = detailId; group = "model"; location.hash = "usage";
  });
  return [split(link("#agents", "← Agents"), viewUsage),
    title(hosts[0].name, "Registration and file evidence only. Tool execution is unverified."),
    ...hosts.map(host => box(split(el("h2", {}, scopeName(host.scope) + " scope"), mono(host.id)),
      text(host.evidence), ...surfaces.map(key => {
        const entries = snapshot[key].filter(row => matchesHost(row, host));
        return stack(cluster(el("h3", {}, titles[key]), tag(...surfaceStates[host.surfaces[key]])),
          entries.length ? registrationTable(key, entries, true) : note("No entries listed"));
      }))),
    box("Health", issueList(sortedIssues(snapshot.issues.filter(i => i.host === detailId))))];
}

function compareServers() {
  const names = [...new Set(snapshot.servers.map(row => row.name))].sort();
  if (!names.length) return null;
  const results = div("stack tight");
  const control = select(names.map(name => [name, name]), names.includes(comparison) ? comparison : names[0], compare);
  function compare() {
    comparison = control.value;
    const selected = snapshot.servers.filter(row => row.name === control.value);
    results.replaceChildren(table(["Host", "Scope", "Configuration", "Transport"], snapshot.hosts.map(host => {
      const found = selected.find(entry => matchesHost(entry, host));
      const state = host.surfaces.servers;
      const status = found ? (found.conflict ? tag("Settings differ", "warn") : tag("Registered", "ok"))
        : state === "read" || state === "missing" ? tag("Not registered") : tag(...surfaceStates[state]);
      return [hostLink(host.id), scopeName(host.scope), status, found?.transport ?? "—"];
    })));
  }
  compare();
  const panel = box("Compare across hosts", field("Server name", control), results,
    note("Matching names may refer to different tools. This view checks registration only."));
  panel.id = "comparison";
  return panel;
}
function entries(key) {
  const help = {
    servers: "Compare registrations by name. Review and apply enable or disable changes on supported hosts. Other entries are view only.",
    skills: "Skills found on disk. Exports may still require manual import in the host.",
    hooks: "Hook registrations by event and host. Commands are hidden and never executed here."
  };
  const hosts = [...new Set(snapshot[key].map(row => row.host))];
  return [title(titles[key], help[key]),
    box("Inventory", ...filterable("Name, host or source", [
      ["Host", [["", "All hosts"], ...hosts.map(id => [id, hostName(id)])]],
      ["Scope", scopeOptions()], ["Ownership", [["", "All entries"], ["yes", "Managed"], ["no", "Unverified"]]]
    ], (match, host, scope, managed) => {
      const rows = snapshot[key].filter(r => (!host || r.host === host) && (!scope || r.scope === scope)
        && (!managed || r.managed === (managed === "yes")) && match(r.name, r.host, hostName(r.host), r.source));
      const grouped = new Map();
      for (const row of rows) grouped.set(row.name, (grouped.get(row.name) ?? 0) + 1);
      const duplicates = [...grouped.values()].filter(n => n > 1).length;
      return rows.length ? [note(num(rows.length) + (rows.length === 1 ? " entry" : " entries") + " · " + duplicates + (duplicates === 1 ? " repeated name" : " repeated names")),
        registrationTable(key, rows), note("Managed means agent-connector ownership was confirmed. Other entries have unverified ownership.")]
        : [empty("No matching entries", "See Agents for unavailable inspections or try different filters.")];
    })), ...(key === "servers" ? [compareServers()] : [])];
}

function health() {
  return [title("Health", "Review configuration findings. Refresh after making changes in the host."),
    box("Findings", ...filterable("Host or finding", [["Scope", scopeOptions()],
      ["Severity", [["", "All levels"], ["error", "Errors"], ["warn", "Warnings"], ["info", "Info"]]]],
    (match, scope, level) => [issueList(sortedIssues(snapshot.issues.filter(i =>
      (!scope || scope === i.scope) && (!level || level === i.severity)
      && match(i.message, i.advice, i.host, hostName(i.host)))))])),
    box("Inspection coverage", snapshot.hosts.length ? table(["Agent", "Scope", "MCP", "Skills", "Hooks"],
      snapshot.hosts.map(host => [hostLink(host.id), scopeName(host.scope),
        ...surfaces.map(key => tag(...surfaceStates[host.surfaces[key]]))]))
      : text("No detected hosts in this scope."), note("Unsupported and uninspected surfaces are excluded from registration counts."))];
}

function settingsView() {
  const project = el("input", { type: "text", placeholder: "Absolute path to a project folder", value: settings.project,
    autoComplete: "off", spellcheck: false });
  const hosts = settings.hosts.filter(host => host.featured).sort((a, b) => a.name.localeCompare(b.name));
  const otherIds = settings.hosts.filter(host => !host.featured).map(host => host.id);
  const checks = hosts.map(host => {
    const input = el("input", { type: "checkbox", checked: settings.exclude.includes(host.id), value: host.id });
    return el("label", { className: "check" }, input, host.name);
  });
  const other = el("input", { type: "checkbox", checked: otherIds.every(id => settings.exclude.includes(id)) });
  const search = el("input", { type: "search", placeholder: "Find a host to exclude", autocomplete: "off" });
  const total = note("");
  total.setAttribute("role", "status");
  function updateHosts() {
    const query = search.value.trim().toLowerCase();
    for (const label of checks) label.hidden = !label.textContent.toLowerCase().includes(query);
    total.textContent = checks.filter(label => label.firstChild.checked).length + " excluded · " +
      checks.filter(label => !label.hidden).length + " featured hosts shown";
  }
  const list = div("grid", checks);
  list.id = "exclusions";
  search.oninput = list.onchange = updateHosts;
  updateHosts();
  const save = el("button", { type: "submit", className: "primary" }, "Save scope");
  const quickSave = el("button", { type: "submit", className: "primary" }, "Save scope");
  const result = div("cluster");
  result.setAttribute("role", "status");
  const form = el("form", { className: "stack" },
    box(split(el("h2", {}, "Inventory scope"), quickSave), field("Optional project folder", project),
      text("User settings are included. Leave the project empty to inspect only this computer’s user scope. The folder does not filter host usage logs."),
      action("Use user scope only", () => { project.value = ""; project.focus(); })),
    box("Excluded hosts", text("Check hosts to omit from inventory and usage in this local manager session."),
      field("Search hosts", search), list,
      el("label", { className: "check" }, other, "Exclude all other integrations"),
      split(total, action("Clear exclusions", () => {
        other.checked = false;
        for (const label of checks) label.firstChild.checked = false;
        updateHosts();
      }))),
    div("cluster save-bar", save, result));
  form.onsubmit = async event => {
    event.preventDefault();
    if (save.disabled) return;
    quickSave.disabled = save.disabled = true;
    result.replaceChildren(note("Saving…"));
    try {
      const exclude = checks.filter(label => label.firstChild.checked).map(label => label.firstChild.value);
      if (other.checked) exclude.push(...otherIds);
      settings = await api("settings", { project: project.value.trim(), exclude });
      nav.querySelectorAll(".tag").forEach(node => node.remove());
      filtersByPage.clear();
      comparison = "";
      snapshot = undefined;
      usage = undefined;
      usageHost = "";
      if (!form.isConnected) {
        await render();
        return;
      }
      project.value = settings.project;
      scopeLabel.textContent = scopeLabel.title = scopeText();
      result.replaceChildren(tag("Scope saved", "ok"), link("#overview", "Return to Overview →"));
    } catch (err) { result.replaceChildren(div("notice bad", err.message)); }
    finally {
      quickSave.disabled = save.disabled = false;
      if (form.isConnected) result.scrollIntoView({ block: "nearest" });
    }
  };
  return [title("Settings", "Changes apply to this local manager session. Host configuration files are untouched."),
    form, box("Host configuration", text("Review a server’s scope before enabling or disabling it. Only a confirmed change writes to a host file."), link("#servers", "Manage MCP servers →")), box("Harness Manager MCP", text("The optional MCP server runs separately. Its scope is set when you start it. Stop that process to end sharing."))];
}

const groups = { platform: "Host", model: "Model", project: "Project", session: "Session", day: "Day" };
const money = cost => cost === undefined ? "—"
  : cost.toLocaleString(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 4 });
const confidence = row => row.confidence === "host-estimated" ? tag("Includes estimates", "warn") : tag("Reported", "ok");
function usageChart() {
  const byDay = new Map(usage.groups.day.map(row => [row.key, row.total]));
  const max = Math.max(...byDay.values(), 1);
  const chart = svg("svg", { viewBox: "0 0 840 150", preserveAspectRatio: "none", role: "img",
    "aria-label": "Daily tokens. Choose daily grouping for exact totals." });
  const date = new Date(usage.sinceMs);
  const width = 840 / usage.days;
  const gap = Math.min(6, width * 0.2);
  for (let i = 0; i < usage.days; i++) {
    const key = [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
    const amount = byDay.get(key);
    const height = amount ? Math.max(3, amount / max * 144) : 2;
    const bar = svg("rect", { x: i * width + gap / 2, y: 150 - height, width: width - gap, height,
      rx: 3, fill: amount === undefined ? "var(--control)" : "var(--accent)" });
    const label = svg("title", {});
    label.textContent = key + " · " + (amount === undefined ? "No records" : num(amount) + " tokens");
    bar.append(label);
    chart.append(bar);
    date.setDate(date.getDate() + 1);
  }
  return box("Daily tokens", div("chart", chart), split(note(new Date(usage.sinceMs).toLocaleDateString()),
    note("Gray marks show no records"), note(new Date(usage.at).toLocaleDateString())));
}
function exportUsage() {
  const file = new Blob([JSON.stringify({ days: usage.days, at: usage.at, sinceMs: usage.sinceMs, host: usageHost || null,
    group, total: usage.total, costCoverage: usage.costCoverage, rows: usage.groups[group],
    truncated: usage.truncated.includes(group), sources: usage.sources }, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(file);
  const anchor = link(url, "");
  anchor.download = "agent-usage-" + group + "-" + usage.days + "d.json";
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function usageSummary() {
  const total = usage.total;
  return [div("grid stats",
      stat("Tokens", num(total.total), "usage", total.confidence === "host-estimated" ? "Includes estimates" : "Host reported"),
      stat("Sessions", num(total.sessions), "agents", "Across selected hosts"),
      stat("Messages", num(total.messages), "hooks", "Logged messages"),
      stat("Logged cost", money(total.cost), "leaderboard", { none: "Unavailable", complete: "All records", partial: "Partial cost only" }[usage.costCoverage])),
    div("grid", usageChart(), box("Token breakdown",
      el("ul", { className: "list" }, Object.entries({ input: "Input", output: "Output", cacheRead: "Cache read",
        cacheWrite: "Cache write", reasoning: "Reasoning" }).map(([key, label]) =>
        el("li", {}, split(label, mono(num(total.tokens[key]))))))))];
}
function analytics() {
  const ranked = page === "leaderboard";
  const available = new Map(settings.hosts.filter(host => host.featured).map(host => [host.id, host.name]));
  for (const { platformId, status } of usage.sources) {
    if (status === "data") available.set(platformId, hostName(platformId));
  }
  if (usageHost) available.set(usageHost, hostName(usageHost));
  const all = [...available].filter(([id]) => !settings.exclude.includes(id)).sort((a, b) => a[1].localeCompare(b[1]));
  const periods = [[1, "Today"], [7, "7 days"], [30, "30 days"], [90, "90 days"], [365, "365 days"]];
  const rows = usage.groups[group];
  const hasData = usage.groups.platform.length > 0;
  const sources = usage.sources;
  const kinds = { data: ["Data available", "ok"], empty: ["No records", ""], "requires-sync": ["No synced data", "warn"], error: ["Unavailable", "bad"] };
  const sourceMap = new Map(sources.map(source => [source.platformId, source.kind]));
  const highest = rows[0]?.total || 1;
  const list = [...rows];
  if (group === "day" && !ranked) list.sort((a, b) => b.key.localeCompare(a.key));
  const body = [title(titles[page], "Conversation totals from local host logs and cached data. These totals exclude separate per-tool telemetry."),
    div("filters",
      field("Period", select(periods, days, e => { days = Number(e.target.value); render(); })),
      field("Host", select([["", "All enabled hosts"], ...all], usageHost, e => { usageHost = e.target.value; render(); })),
      field("Group by", select(Object.entries(groups), group, e => { group = e.target.value; render(); })),
      hasData ? action("Export JSON", exportUsage) : null)];
  if (!hasData) {
    body.push(sources.length
      ? empty("No usage records", "Try a different period or check the sources below. Missing records do not indicate zero usage.")
      : empty("No supported reader", "Choose another host or review your exclusions in Settings."));
  } else {
    if (!ranked) body.push(...usageSummary());
    body.push(box(ranked ? "Ranked by token usage" : "Usage by " + groups[group].toLowerCase(),
      usage.truncated.includes(group) ? div("notice warn", "This view and its export include the top " + rows.length + " rows. Totals cover all records.") : null,
      table([...(ranked ? ["Rank"] : []), groups[group], "Tokens", "Sessions", "Messages", "Logged USD", "Confidence"],
        list.map((row, index) => {
          const label = group === "platform" ? hostName(row.key) : row.key;
          const value = ranked ? stack(mono(num(row.total)), el("progress", { max: highest, value: row.total, ariaLabel: label + " token usage" })) : mono(num(row.total));
          return [...(ranked ? [num(index + 1)] : []), sourceMap.get(row.key) === "synced" && group === "platform" ? stack(label, note("Cached")) : label,
            value, num(row.sessions), num(row.messages), money(row.cost), confidence(row)];
        })),
      note("Project and session names are anonymized. A dash means no cost was supplied. Logged costs can be partial.")));
  }
  if (sources.length) body.push(box("Data sources",
    disclosure(sources.length + " readers · " + usage.skipped.length + " unavailable or awaiting sync",
      table(["Host", "Source", "Status"], sources.map(s =>
        [hostName(s.platformId), s.kind === "synced" ? "Synced cache" : "Local logs", tag(...kinds[s.status])]))),
    note("Cached sources depend on an existing sync. Harness Manager does not start one.")));
  return body;
}

let usageKey = "";
const scan = () => render(true);
const pages = {
  overview: () => snapshot ? overview() : welcome(),
  agents: () => detailId ? agentDetail() : agents(),
  servers: () => entries("servers"), skills: () => entries("skills"), hooks: () => entries("hooks"),
  health, settings: settingsView, usage: analytics, leaderboard: analytics
};

async function render(force = false) {
  const current = ++version;
  const isUsage = page === "usage" || page === "leaderboard";
  const isInventory = !isUsage && page !== "settings";
  const request = "usage?days=" + days + (usageHost ? "&host=" + encodeURIComponent(usageHost) : "");
  stamp.textContent = "";
  refresh.disabled = true;
  refresh.hidden = page === "settings" || (page === "overview" && !snapshot);
  main.setAttribute("aria-busy", "true");
  try {
    if (!settings) {
      settings = await api("settings");
      if (current !== version) return;
      hostNames = new Map(settings.hosts.map(host => [host.id, host.name]));
    }
    if (isUsage && (force || !usage || request !== usageKey)) {
      usage = undefined;
      main.replaceChildren(div("notice", "Reading local usage data…"));
      const result = await api(request);
      if (current !== version) return;
      usage = result;
      usageKey = request;
    } else if (isInventory && (force || (!snapshot && page !== "overview"))) {
      main.replaceChildren(div("notice", "Reading host settings…"));
      const result = await api("inventory");
      if (current !== version) return;
      snapshot = result;
    }
    scopeLabel.textContent = scopeLabel.title = isUsage ? "Usage · " + (usageHost ? hostName(usageHost) : "All enabled hosts") : scopeText();
    if (isUsage || (isInventory && snapshot)) {
      stamp.textContent = "Updated " + time(isUsage ? usage.at : snapshot.at);
      refresh.hidden = false;
    }
    if (snapshot && isInventory) {
      const counts = { agents: countHosts(), health: snapshot.issues.filter(i => i.severity !== "info").length };
      for (const key of surfaces) counts[key] = snapshot[key].length;
      for (const [key, count] of Object.entries(counts)) {
        const anchor = nav.querySelector('a[href="#' + key + '"]');
        anchor.querySelector(".tag")?.remove();
        anchor.append(tag(num(count), key === "health" && count ? "warn" : ""));
      }
    } else if (!snapshot) {
      nav.querySelectorAll(".tag").forEach(node => node.remove());
    }
    main.replaceChildren(...pages[page]().filter(Boolean));
  } catch (err) {
    if (current === version) {
      const message = err.message;
      main.replaceChildren(title("Could not load this view", message), cluster(action("Try again", scan), link("#settings", "Review scope")));
    }
  } finally {
    if (current === version) {
      main.setAttribute("aria-busy", "false");
      refresh.disabled = false;
    }
  }
}
function navigate() {
  const [route, selected] = location.hash.slice(1).split("/");
  page = Object.hasOwn(pages, route) ? route : "overview";
  detailId = page === "agents" ? selected || "" : "";
  document.title = titles[page] + " · Harness Manager";
  for (const anchor of nav.querySelectorAll("a")) {
    if (anchor.hash === "#" + page) anchor.setAttribute("aria-current", "page");
    else anchor.removeAttribute("aria-current");
  }
  main.focus({ preventScroll: true });
  window.scrollTo(0, 0);
  render();
}
refresh.onclick = scan;
window.addEventListener("hashchange", navigate);
navigate();
