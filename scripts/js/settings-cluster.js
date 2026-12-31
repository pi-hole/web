/* Pi-hole: A black hole for Internet advertisements
 *  (c) 2026 Pi-hole, LLC (https://pi-hole.net)
 *  Network-wide ad blocking via your own hardware.
 *
 *  This file is copyright under the latest version of the EUPL.
 *  Please see LICENSE file for your rights under this license. */

/* global utils:false, apiFailure:false */

"use strict";

const csrfToken = document.querySelector('meta[name="csrf-token"]').getAttribute("content");
const apiUrl = document.body.dataset.apiurl;

const refreshInterval = 5000;
// ETag of the cluster settings shown on the page
let clusterTag = null;
let scanned = false;

// The API's own message, plus its hint where it gives one
function errorText(body) {
  try {
    const { error } = JSON.parse(body);
    return error.hint ? `${error.message} - ${error.hint}` : error.message;
  } catch {
    return body;
  }
}

// Answers null on any failure. With an action, the failure is also shown as a
// toast; without one it stays quiet, as the poll runs every few seconds
async function api(path, options = {}, action = null) {
  let response = null;
  try {
    response = await fetch(`${apiUrl}${path}`, {
      ...options,
      headers: { "X-CSRF-TOKEN": csrfToken, ...options.headers },
    });
    if (response.ok) {
      if (path === "/config/cluster") {
        clusterTag = response.headers.get("ETag");
      }

      return await response.json();
    }
  } catch {
    if (action !== null) {
      utils.showAlert("error", "", action, "This Pi-hole could not be reached");
    }

    return null;
  }

  // An expired session goes back to the login page
  apiFailure(response);
  if (action !== null && response.status !== 401) {
    const text =
      response.status === 412
        ? "Settings were changed elsewhere. Please try again."
        : errorText(await response.text());
    utils.showAlert("error", "", action, text);
  }

  return null;
}

function patchConfig(body, action) {
  // Some proxies remove the ETag, the settings are then saved unconditionally
  return api(
    clusterTag ? "/config/cluster" : "/config",
    {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        ...(clusterTag && { "If-Match": clusterTag }),
      },
      body: JSON.stringify({ config: body }),
    },
    action
  );
}

function badge(kind, text, title = "") {
  const tip = title ? ` title="${utils.escapeHtml(title)}"` : "";
  return `<span class="badge text-bg-${kind}"${tip}>${text}</span>`;
}

function members(cluster) {
  const node = cluster.node;
  const list = cluster.peers.map(peer => ({
    name: peer.name || peer.url,
    url: peer.url,
    address: peer.address,
    self: peer.self,
    knowsUs: peer.knows_us,
    reachable: peer.reachable,
    resolving: peer.resolving,
    vipCapable: peer.vip_capable,
    // Only this node knows whether another machine shares its identity
    identityShared: peer.self ? node.identity_shared : peer.identity_shared,
    id: peer.id,
    version: peer.version,
    branch: peer.branch,
    clock: peer.clock,
    lastSeen: peer.last_seen,
    sees: peer.sees,
    error: peer.error,
    dhcp: peer.dhcp,
    vipHeld: peer.vip.held,
    sync: peer.sync,
  }));

  // Until the first round has finished, no member is known to be this node
  if (list.every(entry => !entry.self) && cluster.peers.every(peer => peer.id !== node.id)) {
    list.unshift({
      name: node.name,
      url: null,
      address: null,
      self: true,
      knowsUs: true,
      reachable: cluster.running,
      resolving: node.resolving,
      vipCapable: node.vip_capable,
      identityShared: node.identity_shared,
      id: node.id,
      version: node.version,
      branch: node.branch,
      clock: null,
      lastSeen: null,
      sees: null,
      error: null,
      dhcp: node.dhcp,
      vipHeld: node.vip.held,
      sync: node.sync,
    });
  }

  return list;
}

function roleBadges(entry, list) {
  const badges = [];
  if (entry.self) {
    badges.push(badge("primary", "this Pi-hole"));
  }

  if (entry.dhcp.active) {
    badges.push(badge("secondary", "DHCP"));
  }

  if (entry.vipHeld) {
    badges.push(badge("info", "virtual IP"));
  }

  // An unreachable node reports nothing, so it is not judged. Not capable but
  // configured is a passing state, e.g., a rebuild of its lists
  if (entry.reachable && entry.dhcp.failover && !entry.dhcp.configured) {
    badges.push(badge("warning", "cannot serve DHCP"));
  } else if (entry.reachable && entry.dhcp.failover && !entry.dhcp.capable) {
    badges.push(badge("secondary", "not ready for DHCP", "Can take DHCP over again shortly"));
  } else if (
    entry.reachable &&
    !entry.dhcp.failover &&
    list.some(other => other.reachable && other.dhcp.failover)
  ) {
    badges.push(badge("secondary", "DHCP failover off"));
  }

  // Answers every poll but never sends this node anything
  if (entry.reachable && !entry.self && !entry.knowsUs) {
    badges.push(badge("warning", "does not list this Pi-hole"));
  }

  return badges.join(" ");
}

function nodeState(entry, ours) {
  if (!entry.reachable) {
    return "danger";
  }

  if (!entry.resolving || entry.identityShared) {
    return "warning";
  }

  return inSync(entry, ours) ? "success" : "warning";
}

function statusLine(entry, vipAddress) {
  if (!entry.reachable) {
    return entry.self && !entry.error
      ? "not running"
      : `<span title="${utils.escapeHtml(entry.error ?? "")}">not reachable</span>`;
  }

  if (!entry.resolving) {
    return "not answering DNS";
  }

  if (entry.identityShared) {
    return "shares its identity with another Pi-hole";
  }

  if (vipAddress && !entry.vipCapable) {
    return "cannot hold the virtual IP address";
  }

  return "in the cluster";
}

// Null where a fingerprint is missing: two unknowns do not make a match
function differences(entry, ours) {
  const mine = ours.sync;
  const theirs = entry.sync;
  if (!mine.config.hash || !theirs.config.hash || !mine.gravity.hash || !theirs.gravity.hash) {
    return null;
  }

  // Credentials only travel, and are only compared, between nodes accepting them
  const bothAccept = mine.config.accepts_credentials && theirs.config.accepts_credentials;
  const bothKnown = Boolean(mine.config.credentials && theirs.config.credentials);
  const passwords =
    bothAccept && bothKnown && theirs.config.credentials !== mine.config.credentials;
  // Every node salts a password from the environment itself, so equal ones do not match
  const pinned = Boolean(mine.config.pinned_credentials || theirs.config.pinned_credentials);
  return {
    settings: theirs.config.hash !== mine.config.hash,
    lists: theirs.gravity.hash !== mine.gravity.hash,
    passwords: passwords && !pinned,
    passwordsPinned: passwords && pinned,
  };
}

// Why settings can differ for good: no push closes either of these
function settingsHint(entry, ours) {
  if (entry.version !== ours.version) {
    return "Runs a different Pi-hole version";
  }

  return ours.sync.config.pinned || entry.sync.config.pinned
    ? "Some settings are fixed by environment variables"
    : "";
}

// Whether anything this node knows of keeps the two apart
function inSync(entry, ours) {
  if (!ours || entry.sync.gravity.owed) {
    return !entry.sync.gravity.owed;
  }

  if (entry.self) {
    const config = entry.sync.config;
    return !(config.wants_credentials && !config.accepts_credentials);
  }

  const differ = differences(entry, ours);
  return differ === null || (!differ.settings && !differ.lists && !differ.passwords);
}

function syncBadges(entry, ours) {
  const config = entry.sync.config;
  const owed = entry.sync.gravity.owed;
  const badges = owed ? [badge("warning", "lists not rebuilt")] : [];

  if (entry.self) {
    // Asked for, but held back while any member is reached without https
    if (config.wants_credentials && !config.accepts_credentials) {
      badges.push(badge("warning", "passwords not synced", "Needs https on every Pi-hole"));
    }

    return badges.join(" ");
  }

  const differ = differences(entry, ours);
  if (differ === null) {
    return [...badges, badge("secondary", "sync unknown")].join(" ");
  }

  if (differ.settings) {
    badges.push(badge("warning", "settings differ", settingsHint(entry, ours)));
  }

  if (differ.lists && !owed) {
    badges.push(badge("warning", "lists differ"));
  }

  if (differ.passwords) {
    badges.push(badge("warning", "passwords differ"));
  } else if (differ.passwordsPinned) {
    badges.push(badge("secondary", "passwords not synced", "Fixed by an environment variable"));
  }

  return badges.length > 0 ? badges.join(" ") : badge("success", "in sync");
}

// What the colors and chips say, for screen readers
function spokenState(entry, ours) {
  const state = { success: "working", warning: "needs attention", danger: "not reachable" };
  return [
    entry.name,
    state[nodeState(entry, ours)],
    entry.dhcp.active ? "serves DHCP" : "",
    entry.vipHeld ? "holds the virtual IP" : "",
  ]
    .filter(Boolean)
    .join(", ");
}

// What a says about b: first hand for this node, published for the others,
// and nothing at all for a node that did not answer
function linkView(a, b) {
  if (a.self) {
    return b.reachable;
  }

  if (!a.reachable || !Array.isArray(a.sees) || !b.url) {
    return null;
  }

  return a.sees.includes(b.url);
}

function linkState(a, b) {
  const both = [linkView(a, b), linkView(b, a)].filter(view => view !== null);
  if (both.length === 0) {
    return "unknown";
  }

  if (both.every(Boolean)) {
    return "up";
  }

  return both.every(view => !view) ? "down" : "oneway";
}

const nodeKey = entry => entry.url ?? "self";
let selectedNode = null;
let lastRender = null;
let lastTopology = null;

function renderTopology(list) {
  const svg = document.querySelector("#cluster-topology");
  const style = getComputedStyle(document.body);
  const color = name => style.getPropertyValue(`--bs-${name}`).trim() || "#888";
  const ours = list.find(entry => entry.self);

  // Drawn at the size it is shown, so the text stays readable on a phone
  const width = Math.max(svg.clientWidth, 320);
  const cx = width / 2;
  const rx = Math.max(cx - 90, 0);
  const ry = Math.min(160, width * 0.3);
  const r = 30;

  // This node first, so the picture keeps its shape while members come and go
  const ordered = [...list.filter(entry => entry.self), ...list.filter(entry => !entry.self)];
  const step = (2 * Math.PI) / ordered.length;
  const start = ordered.length === 2 ? Math.PI : -Math.PI / 2;
  const points = ordered.map((entry, index) => {
    const angle = start + step * index;
    const one = ordered.length === 1;
    return {
      entry,
      x: one ? cx : cx + rx * Math.cos(angle),
      y: one ? 0 : ry * Math.sin(angle),
    };
  });

  // Fitted around the nodes, with room for the labels below them
  const top = Math.min(...points.map(point => point.y));
  for (const point of points) {
    point.y += r + 20 - top;
  }

  const height = Math.max(...points.map(point => point.y)) + r + 56;

  const at = value => value.toFixed(1);
  const links = {
    up: { stroke: color("success"), extra: ' opacity="0.35"' },
    oneway: { stroke: color("warning"), extra: ' stroke-dasharray="8 4"' },
    down: { stroke: color("danger"), extra: ' stroke-dasharray="5 5" opacity="0.6"' },
    unknown: { stroke: color("secondary-color"), extra: ' stroke-dasharray="2 5" opacity="0.4"' },
  };
  const parts = [
    `<defs><filter id="cluster-glow" x="-50%" y="-50%" width="200%" height="200%">
      <feGaussianBlur stdDeviation="2.5" result="blur" />
      <feMerge><feMergeNode in="blur" /><feMergeNode in="SourceGraphic" /></feMerge>
    </filter></defs>`,
  ];
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      const link = links[linkState(points[i].entry, points[j].entry)];
      parts.push(
        `<line x1="${at(points[i].x)}" y1="${at(points[i].y)}" x2="${at(points[j].x)}" y2="${at(
          points[j].y
        )}" stroke="${link.stroke}" stroke-width="2" stroke-linecap="round"${link.extra} />`
      );
      // A healthy link carries traffic both ways, drawn as packets in each direction
      if (link === links.up) {
        const line = parts.at(-1).replace(' opacity="0.35"', "");
        parts.push(
          line.replace("<line", '<line class="cluster-packets"'),
          line.replace("<line", '<line class="cluster-packets back"')
        );
      }
    }
  }

  // Names are as long as their owner made them, so what does not fit is cut
  const room = ordered.length > 2 ? Math.min(150, (2 * Math.PI * rx) / ordered.length) : 220;
  const fit = (text, size) => {
    const max = Math.floor(room / (0.58 * size));
    return text.length > max ? `${text.slice(0, Math.max(1, max - 3))}...` : text;
  };

  for (const point of points) {
    const entry = point.entry;
    const state = color(nodeState(entry, ours));
    const selected = nodeKey(entry) === selectedNode ? " selected" : "";
    const marks = [
      entry.dhcp.active ? { text: "DHCP", fill: color("secondary") } : null,
      entry.vipHeld ? { text: "VIP", fill: color("info") } : null,
    ].filter(Boolean);
    const chips = marks
      .map((mark, index) => {
        const x = point.x + (index - (marks.length - 1) / 2) * 38;
        return `<rect x="${at(x - 17)}" y="${at(point.y + r - 7)}" width="34" height="14" rx="7"
            fill="${mark.fill}" />
          <text x="${at(x)}" y="${at(point.y + r)}" text-anchor="middle" dominant-baseline="central"
            font-size="9" font-weight="700" fill="#fff">${mark.text}</text>`;
      })
      .join("");
    const under = entry.reachable
      ? (entry.url ?? "").replace(/^https?:\/\//u, "")
      : "not reachable";

    parts.push(
      `<g class="cluster-node${selected}" data-node="${utils.escapeHtml(nodeKey(entry))}" role="button" tabindex="0"
          aria-label="${utils.escapeHtml(spokenState(entry, ours))}" aria-pressed="${selected !== ""}">
        <circle class="cluster-halo" cx="${at(point.x)}" cy="${at(point.y)}" r="${r + 8}" fill="${state}" />
        ${
          entry.reachable
            ? `<circle class="cluster-ping" cx="${at(point.x)}" cy="${at(point.y)}" r="${r}"
            fill="none" stroke="${state}" />`
            : ""
        }
        <circle cx="${at(point.x)}" cy="${at(point.y)}" r="${r}" fill="${color("body-bg")}"
            stroke="${state}" stroke-width="${entry.self ? 3 : 2}" filter="url(#cluster-glow)" />
        <text class="cluster-icon" x="${at(point.x)}" y="${at(point.y - 2)}" text-anchor="middle"
            dominant-baseline="central" fill="${state}">&#xf233;</text>
        ${chips}
        <text x="${at(point.x)}" y="${at(point.y + r + 26)}" text-anchor="middle" font-size="14"
            font-weight="${entry.self ? 700 : 500}" fill="${color("body-color")}">${utils.escapeHtml(
              fit(entry.name, 14)
            )}</text>
        <text class="font-monospace" x="${at(point.x)}" y="${at(point.y + r + 42)}" text-anchor="middle" font-size="11"
            fill="${color("secondary-color")}">${utils.escapeHtml(fit(under, 11))}</text>
      </g>`
    );
  }

  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("height", height);

  // Keep the focused node and its running animations on unchanged polls.
  const topology = parts.join("\n");
  if (topology === lastTopology) {
    return;
  }

  const focused = svg.contains(document.activeElement) ? document.activeElement.dataset.node : null;
  svg.innerHTML = topology;
  lastTopology = topology;
  if (focused) {
    svg.querySelector(`[data-node="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  }
}

function ago(seconds) {
  const passed = Math.max(0, Math.round(Date.now() / 1000 - seconds));
  return passed < 120 ? `${passed} s ago` : `${Math.round(passed / 60)} min ago`;
}

function detailRows(entry) {
  const rows = [];
  if (entry.version) {
    const branch = entry.branch ? ` (${utils.escapeHtml(entry.branch)})` : "";
    rows.push(["Version", `${utils.escapeHtml(entry.version)}${branch}`]);
  }

  if (entry.clock && entry.reachable) {
    const offset = `${entry.clock.offset >= 0 ? "+" : ""}${entry.clock.offset.toFixed(2)} s`;
    rows.push([
      "Clock",
      entry.clock.agrees ? offset : `<span class="text-warning">${offset}</span>`,
    ]);
  }

  if (entry.lastSeen) {
    rows.push(["Last seen", ago(entry.lastSeen)]);
  }

  if (entry.error) {
    rows.push(["Error", `<span class="text-danger">${utils.escapeHtml(entry.error)}</span>`]);
  }

  if (entry.id) {
    rows.push(["Identity", `<code class="small">${utils.escapeHtml(entry.id)}</code>`]);
  }

  return rows
    .map(
      ([label, value]) =>
        `<dt class="col-4 col-md-2">${label}</dt><dd class="col-8 col-md-10">${value}</dd>`
    )
    .join("");
}

function renderDetails(list, cluster) {
  const box = document.querySelector("#cluster-details");
  const entry = list.find(item => nodeKey(item) === selectedNode);
  box.hidden = !entry;
  if (!entry) {
    return;
  }

  const ours = list.find(item => item.self);
  const where =
    entry.address && entry.url && !entry.url.includes(entry.address)
      ? `${entry.url} (${entry.address})`
      : (entry.url ?? "");
  const sync = entry.reachable && ours ? syncBadges(entry, ours) : "";

  box.innerHTML = `
      <div class="d-flex align-items-start">
        <div>
          <strong class="fs-5">${utils.escapeHtml(entry.name)}</strong><br>
          <span class="text-body-secondary small">${utils.escapeHtml(where)}</span>
        </div>
        <button type="button" class="btn-close ms-auto" aria-label="Close"></button>
      </div>
      <div class="mt-2">${roleBadges(entry, list)} ${sync}</div>
      <div class="small text-body-secondary mt-1">${statusLine(entry, cluster.node.vip.address)}</div>
      <dl class="row small mb-0 mt-3">${detailRows(entry)}</dl>`;
  box.querySelector(".btn-close").addEventListener("click", () => selectNode(null));
}

function renderNodes(list, cluster) {
  lastRender = [list, cluster];
  renderTopology(list);
  renderDetails(list, cluster);
}

function selectNode(key) {
  selectedNode = selectedNode === key ? null : key;
  if (lastRender) {
    renderNodes(...lastRender);
  }
}

function setupTopology() {
  const svg = document.querySelector("#cluster-topology");
  const pick = event => {
    const node = event.target.closest("[data-node]");
    if (node) {
      selectNode(node.dataset.node);
    }
  };

  svg.addEventListener("click", pick);
  svg.addEventListener("keydown", event => {
    if (event.key !== "Enter" && event.key !== " ") {
      return;
    }

    event.preventDefault();
    // AdminLTE would also call click(), which SVG groups do not implement.
    event.stopPropagation();
    pick(event);
  });
  addEventListener("resize", () => lastRender && renderTopology(lastRender[0]));
}

function vipWarning(settings, list, cluster) {
  if (!settings.vip.address) {
    // Without it, clients keep asking the node that gave them their lease
    const moving = cluster.dhcp_owner && list.some(entry => entry.dhcp.failover);
    return moving ? "Recommended with DHCP failover" : "";
  }

  // A node out of reach may be the one holding it
  const placed = list.some(entry => entry.vipHeld || !entry.reachable);
  return cluster.running && !placed ? "Not held by any Pi-hole" : "";
}

// The switch only applies to this node, so it needs a second one to take over
function failoverWarning(settings, list) {
  const others = list.filter(entry => !entry.self);
  const alone = others.every(entry => entry.reachable && !entry.dhcp.failover);
  return settings.dhcp.failover && others.length > 0 && alone
    ? "Also needed on another Pi-hole"
    : "";
}

function renderControls(settings, list, cluster) {
  // An edit that is not saved yet survives the poll
  const toggle = document.querySelector("#toggle-failover");
  const savedFailover = toggle.dataset.saved === "true";
  if (toggle.checked === savedFailover) {
    toggle.checked = settings.dhcp.failover;
  }

  toggle.dataset.saved = String(settings.dhcp.failover);

  const field = document.querySelector("#vip-address");
  if (field.value === (field.dataset.saved ?? "")) {
    field.value = settings.vip.address;
  }

  field.dataset.saved = settings.vip.address;

  renderNote(
    "#failover-note",
    failoverWarning(settings, list),
    "Another Pi-hole takes over DHCP when one fails"
  );
  renderNote(
    "#vip-note",
    vipWarning(settings, list, cluster),
    "Moves to another Pi-hole when one fails"
  );
}

function renderNote(selector, warning, hint) {
  const note = document.querySelector(selector);
  note.textContent = warning || hint;
  note.classList.toggle("text-warning", warning !== "");
}

// Everything FTL has seen or is using on the segment with the default route
function takenAddresses(devices, gateway, interfaces) {
  const taken = new Set();
  for (const device of devices.devices) {
    for (const ip of device.ips) {
      taken.add(ip.ip);
    }
  }

  const route = gateway.gateway.find(entry => entry.family === "inet");
  if (!route) {
    return null;
  }

  taken.add(route.address);
  let subnet = null;
  for (const iface of interfaces.interfaces) {
    const global = (iface.addresses ?? []).filter(
      address => address.family === "inet" && address.scope === "universe"
    );
    for (const address of global) {
      taken.add(address.address);
      if (iface.name === route.interface && !subnet) {
        subnet = { address: address.address, prefixlen: address.prefixlen };
      }
    }
  }

  return subnet ? { subnet, taken } : null;
}

const toNumber = address =>
  address.split(".").reduce((total, part) => total * 256 + Number(part), 0);
const toAddress = value =>
  [16_777_216, 65_536, 256, 1].map(unit => Math.floor(value / unit) % 256).join(".");

// The highest free address outside the DHCP range: routers and fixed hosts
// sit at the bottom of a subnet far more often than at the top
function freeAddress(subnet, taken, dhcp) {
  const bits = subnet.prefixlen;
  if (bits < 8 || bits > 30) {
    return null;
  }

  const size = 2 ** (32 - bits);
  const network = Math.floor(toNumber(subnet.address) / size) * size;
  // Also while DHCP is off here, another member may serve the same range
  const first = toNumber(dhcp.start);
  const last = toNumber(dhcp.end);

  for (let value = network + size - 2; value > network; value--) {
    const address = toAddress(value);
    if (taken.has(address) || (value >= first && value <= last)) {
      continue;
    }

    return address;
  }

  return null;
}

async function suggestAddress() {
  const [devices, gateway, interfaces, dhcp] = await Promise.all([
    api("/network/devices?max_devices=999&max_addresses=999"),
    api("/network/gateway"),
    api("/network/interfaces"),
    api("/config/dhcp"),
  ]);
  if (!devices || !gateway || !interfaces || !dhcp) {
    utils.showAlert("error", "", "No address suggested", "Could not look up the network");
    return;
  }

  const known = takenAddresses(devices, gateway, interfaces);
  const address = known && freeAddress(known.subnet, known.taken, dhcp.config.dhcp);
  if (!address) {
    utils.showAlert("warning", "", "No free address found", "Enter one yourself");
    return;
  }

  // A device that is switched off is not in the lists, hence only a suggestion
  const field = document.querySelector("#vip-address");
  field.value = address;
  field.focus();
  utils.showAlert("info", "", "Suggested address", "Make sure it is really free, then save it");
}

async function lockControls() {
  const answer = await api("/config/cluster?detailed=true");
  if (!answer) {
    return;
  }

  const { enabled, dhcp, vip } = answer.config.cluster;
  for (const [selector, setting] of [
    ["#toggle-failover", dhcp.failover],
    ["#vip-address", vip.address],
    ["#vip-suggest", vip.address],
    ["#leave-go", enabled],
  ]) {
    if (!setting.flags.env_var) {
      continue;
    }

    const control = document.querySelector(selector);
    control.disabled = true;
    control.title = "Set by an environment variable";
  }
}

function setupControls() {
  const save = document.querySelector("#cluster-save");
  save.addEventListener("click", () => {
    // A different tab or cluster member may have changed the other setting
    // since our last poll. Only send fields edited on this page.
    const cluster = {};
    const toggle = document.querySelector("#toggle-failover");
    const field = document.querySelector("#vip-address");
    if (String(toggle.checked) !== toggle.dataset.saved) {
      cluster.dhcp = { failover: toggle.checked };
    }

    const address = field.value.trim();
    if (address !== field.dataset.saved) {
      cluster.vip = { address };
    }

    if (Object.keys(cluster).length === 0) {
      utils.showAlert("info", "", "No changes to save", "");
      return;
    }

    save.disabled = true;
    patchConfig({ cluster }, "Error while applying settings")
      .then(answer => {
        if (!answer) {
          return;
        }

        utils.showAlert(
          "success",
          "fa-solid fa-fw fa-floppy-disk",
          "Successfully saved and applied settings",
          ""
        );
        utils.loadingOverlay(true);
      })
      .finally(() => {
        save.disabled = false;
      });
  });

  const suggest = document.querySelector("#vip-suggest");
  suggest.addEventListener("click", () => {
    suggest.disabled = true;
    suggestAddress().finally(() => {
      suggest.disabled = false;
    });
  });
}

const notice = text => `<div class="list-group-item text-body-secondary">${text}</div>`;

function renderFound(nodes) {
  const box = document.querySelector("#join-found");
  if (nodes.length === 0) {
    box.innerHTML = notice("No cluster found on this network");
    return;
  }

  // A Pi-hole answers over IPv4 and IPv6. Its link-local address is only
  // offered when there is no other, as IPv4 clients cannot use it.
  const routable = nodes.filter(node => !node.address.startsWith("fe80:"));
  box.innerHTML = (routable.length > 0 ? routable : nodes)
    .map(node => {
      const joinable = typeof node.url === "string";
      return `<button type="button" class="list-group-item list-group-item-action${
        joinable ? "" : " disabled"
      }" data-url="${utils.escapeHtml(node.url ?? "")}">
          <i class="fa-solid fa-server"></i> ${utils.escapeHtml(node.address)}
          <span class="text-body-secondary">(${
            joinable ? utils.escapeHtml(node.url) : "no https, cannot be joined"
          })</span>
        </button>`;
    })
    .join("");

  for (const button of box.querySelectorAll("button[data-url]")) {
    button.addEventListener("click", () => {
      document.querySelector("#join-url").value = button.dataset.url;
      document.querySelector("#join-password").focus();
    });
  }
}

function setupScan() {
  const scan = document.querySelector("#join-scan");
  const box = document.querySelector("#join-found");
  scan.addEventListener("click", () => {
    scan.disabled = true;
    box.innerHTML = notice("Scanning...");
    api("/cluster/discover", {}, "Error while scanning the network")
      .then(answer => {
        // A failed scan rules nothing out, so it offers no new cluster either
        if (!answer) {
          box.innerHTML = notice("Scan failed - try again or enter an address below");
          return;
        }

        renderFound(answer.nodes);
        // Only clustered Pi-holes answer, so any answer is a cluster to join
        document.querySelector("#create-card").hidden = answer.nodes.length > 0;
      })
      .finally(() => {
        scan.disabled = false;
      });
  });
}

// Without the path of the web interface, e.g., when pasted from the address bar
const baseUrl = value =>
  value
    .trim()
    .replace(/(?<host>[^/])\/admin(?:\/.*)?$/u, "$<host>")
    .replace(/\/$/u, "");

function setupCreate() {
  const create = document.querySelector("#create-go");
  const createSelf = document.querySelector("#create-self");

  // pi.hole and localhost lead every Pi-hole to itself
  if (!/^(?:pi\.hole|localhost|127\..*|\[::1\])$/iu.test(location.hostname)) {
    createSelf.value = location.origin;
  }

  // An http member keeps passwords from traveling anywhere in the cluster
  if (location.protocol !== "https:") {
    const hint = document.querySelector("#create-hint");
    hint.textContent = "How the other Pi-holes will reach this one. Prefer https://";
    hint.classList.add("text-warning");
  }

  create.addEventListener("click", () => {
    const url = baseUrl(createSelf.value);
    if (url === "") {
      utils.showAlert(
        "warning",
        "",
        "Address missing",
        "Enter how the other Pi-holes reach this one"
      );
      return;
    }

    create.disabled = true;
    patchConfig({ cluster: { enabled: true, members: [url] } }, "Error while creating the cluster")
      .then(answer => {
        if (answer) {
          utils.showAlert("success", "", "Cluster created", "Pi-hole is restarting");
        }
      })
      .finally(() => {
        create.disabled = false;
      });
  });
}

function join(body) {
  const go = document.querySelector("#join-go");
  go.disabled = true;
  api(
    "/cluster/join",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
    "Error while joining the cluster"
  )
    .then(answer => {
      if (answer?.joined !== true) {
        return;
      }

      document.querySelector("#join-password").value = "";
      utils.showAlert("success", "", "Joined", "Pi-hole is restarting");
    })
    .finally(() => {
      go.disabled = false;
    });
}

function joinRequest() {
  const body = {
    url: baseUrl(document.querySelector("#join-url").value),
    password: document.querySelector("#join-password").value,
  };

  const pin = document.querySelector("#join-pin").value.trim();
  if (pin !== "") {
    body.pin = pin;
  }

  const totp = document.querySelector("#join-totp").value.trim();
  if (totp !== "") {
    body.totp = totp;
  }

  return body;
}

function setupJoin() {
  const go = document.querySelector("#join-go");

  // FTL refuses a join without a fingerprint unless a CA checks the certificate
  let haveCA = false;
  api("/config/cluster/tls/ca").then(answer => {
    haveCA = Boolean(answer?.config.cluster.tls.ca);
    if (haveCA) {
      document.querySelector("#join-pin-note").textContent =
        "Optional - shown on its Cluster settings page";
    }
  });

  // The other Pi-hole's password crosses this connection
  if (location.protocol !== "https:") {
    document.querySelector("#join-insecure").hidden = false;
    go.disabled = true;
  }

  go.addEventListener("click", () => {
    const body = joinRequest();
    if (body.url === "") {
      utils.showAlert("warning", "", "Nothing to join", "Pick or enter a Pi-hole first");
      return;
    }

    if (body.pin === undefined && !haveCA) {
      utils.showAlert(
        "warning",
        "",
        "Fingerprint missing",
        "Shown on the Cluster settings page of that Pi-hole"
      );
      return;
    }

    utils.confirmDialog({
      text:
        `Join the cluster of ${utils.escapeHtml(body.url)}?<br><br>` +
        "<strong>This Pi-hole's settings, lists and password are replaced. This cannot be undone.</strong>",
      title: "Confirmation required",
      onConfirm() {
        join(body);
      },
      confirmButton: "Yes, join",
      cancelButton: "No, go back",
      confirmButtonClass: "btn-danger",
      cancelButtonClass: "btn-secondary",
    });
  });
}

function leave() {
  const go = document.querySelector("#leave-go");
  // One member told is enough, it passes the change on to the others
  const others = lastRender?.[0].filter(entry => !entry.self) ?? [];
  const alone = others.length > 0 && others.every(entry => !entry.reachable);
  go.disabled = true;
  api("/cluster/leave", { method: "POST" }, "Error while leaving the cluster")
    .then(answer => {
      if (answer?.leaving !== true) {
        return;
      }

      if (answer.restarting && !alone) {
        utils.showAlert("info", "", "Leaving the cluster", "Pi-hole is restarting");
      } else if (alone || answer.peers_told === false) {
        // No member was reachable, or clustering never started here
        utils.showAlert(
          "warning",
          "",
          "Left the cluster",
          "Remove this Pi-hole from the member list of the others"
        );
      } else {
        utils.showAlert("info", "", "Left the cluster", "Clustering is switched off");
      }
    })
    .finally(() => {
      go.disabled = false;
    });
}

function setupLeave() {
  document.querySelector("#leave-go").addEventListener("click", () => {
    utils.confirmDialog({
      text: "Are you sure you want to leave the cluster?",
      title: "Confirmation required",
      onConfirm: leave,
      confirmButton: "Yes, leave",
      cancelButton: "No, go back",
      confirmButtonClass: "btn-danger",
      cancelButtonClass: "btn-secondary",
    });
  });
}

async function refresh() {
  // Finish both reads before scheduling another poll. A late reply must not
  // replace a newer snapshot, and a stalled read must not stop updates.
  const next = performance.now() + refreshInterval;
  const options = { signal: AbortSignal.timeout?.(2 * refreshInterval) };
  const [status, config] = await Promise.all([
    api("/cluster/status", options),
    api("/config/cluster", options),
  ]);
  utils.setTimer(refresh, Math.max(0, next - performance.now()));

  const failed = !status || !config;
  document.querySelector("#cluster-error").hidden = !failed;
  if (failed) {
    // What is on the page is no longer known to be true
    document.querySelector("#cluster-body").hidden = true;
    return;
  }

  const cluster = status.cluster;
  const settings = config.config.cluster;
  document.querySelector("#cluster-disabled").hidden = cluster.enabled;
  document.querySelector("#cluster-body").hidden = !cluster.enabled;

  if (!cluster.enabled) {
    // Scanned once, unprompted: whether to join or create depends on it
    if (!scanned) {
      scanned = true;
      document.querySelector("#join-scan").click();
    }

    return;
  }

  document.querySelector("#cluster-not-running").hidden = cluster.running;
  document.querySelector("#cluster-not-running-why").textContent =
    settings.members.length === 0 ? "No members are configured." : "See the FTL log for why.";

  const pin = cluster.node.pin ?? "";
  document.querySelector("#pin-card").hidden = !pin;
  // Replacing the text clears a fingerprint selected for copying.
  const fingerprint = document.querySelector("#node-pin");
  if (fingerprint.textContent !== pin) {
    fingerprint.textContent = pin;
  }

  const list = members(cluster);
  renderNodes(list, cluster);
  renderControls(settings, list, cluster);
}

document.addEventListener("DOMContentLoaded", () => {
  setupScan();
  setupCreate();
  setupJoin();
  setupLeave();
  setupControls();
  lockControls();
  setupTopology();
  refresh();
});
