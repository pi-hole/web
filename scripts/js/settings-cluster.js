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

let refreshTimer = null;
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
  } catch {
    if (action !== null) {
      utils.showAlert("error", "", action, "This Pi-hole could not be reached");
    }

    return null;
  }

  if (response.ok) {
    return response.json();
  }

  // An expired session goes back to the login page
  apiFailure(response);
  if (action !== null && response.status !== 401) {
    utils.showAlert("error", "", action, errorText(await response.text()));
  }

  return null;
}

function patchConfig(body, action) {
  return api(
    "/config",
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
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
    version: peer.version,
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
      version: node.version,
      error: null,
      dhcp: node.dhcp,
      vipHeld: node.vip.held,
      sync: node.sync,
    });
  }

  return list;
}

function roleBadges(entry) {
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
  }

  // Answers every poll but never sends this node anything
  if (entry.reachable && !entry.self && !entry.knowsUs) {
    badges.push(badge("warning", "does not list this Pi-hole"));
  }

  return badges.join(" ");
}

function nodeState(entry) {
  if (!entry.reachable) {
    return "danger";
  }

  return entry.resolving && !entry.identityShared ? "success" : "warning";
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
  return {
    settings: theirs.config.hash !== mine.config.hash,
    lists: theirs.gravity.hash !== mine.gravity.hash,
    passwords: bothAccept && bothKnown && theirs.config.credentials !== mine.config.credentials,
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
    const pinned = ours.sync.config.pinned_credentials || config.pinned_credentials;
    badges.push(
      badge("warning", "passwords differ", pinned ? "Fixed by an environment variable" : "")
    );
  }

  return badges.length > 0 ? badges.join(" ") : badge("success", "in sync");
}

function nodeCard(entry, ours, vipAddress) {
  const where =
    entry.address && entry.url && !entry.url.includes(entry.address)
      ? `${entry.url} (${entry.address})`
      : (entry.url ?? "");
  const sync = entry.reachable && ours ? syncBadges(entry, ours) : "";

  return `
      <div class="card border-${nodeState(entry)}">
        <div class="card-body">
          <h3 class="mb-0">${utils.escapeHtml(entry.name)}</h3>
          <span class="text-body-secondary small">${utils.escapeHtml(where) || "&nbsp;"}</span>
          <div class="mt-2">${roleBadges(entry)}</div>
          <hr class="my-2">
          <div class="small text-body-secondary">${statusLine(entry, vipAddress)}</div>
          <div class="mt-1">${sync}</div>
        </div>
      </div>`;
}

function renderNodes(list, cluster) {
  const ours = list.find(entry => entry.self);
  // Widest card that still fits the number of nodes on one row
  const width = list.length >= 4 ? "col-xl-3 col-md-6" : "col-lg-4 col-md-6";

  document.querySelector("#cluster-nodes").innerHTML = list
    .map(entry => `<div class="${width}">${nodeCard(entry, ours, cluster.node.vip.address)}</div>`)
    .join("");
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

  const warning = vipWarning(settings, list, cluster);
  const note = document.querySelector("#vip-note");
  note.textContent = warning || "Moves to another Pi-hole when one fails";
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
  const first = dhcp.active ? toNumber(dhcp.start) : 0;
  const last = dhcp.active ? toNumber(dhcp.end) : 0;

  for (let value = network + size - 2; value > network; value--) {
    const address = toAddress(value);
    if (taken.has(address) || (dhcp.active && value >= first && value <= last)) {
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

function setupControls() {
  const save = document.querySelector("#cluster-save");
  save.addEventListener("click", () => {
    save.disabled = true;
    const failover = document.querySelector("#toggle-failover").checked;
    const address = document.querySelector("#vip-address").value.trim();
    patchConfig(
      { cluster: { dhcp: { failover }, vip: { address } } },
      "Error while applying settings"
    )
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

  box.innerHTML = nodes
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

function setupCreate() {
  const create = document.querySelector("#create-go");
  const createSelf = document.querySelector("#create-self");

  // pi.hole is answered by every Pi-hole, so it names none in particular
  if (!/^pi\.hole$/iu.test(location.hostname)) {
    createSelf.value = location.origin;
  }

  // An http member keeps passwords from traveling anywhere in the cluster
  if (location.protocol !== "https:") {
    const hint = document.querySelector("#create-hint");
    hint.textContent = "How the other Pi-holes will reach this one. Prefer https://";
    hint.classList.add("text-warning");
  }

  create.addEventListener("click", () => {
    const url = createSelf.value.trim();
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
    url: document.querySelector("#join-url").value.trim(),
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

    $.confirm({
      text:
        `Join the cluster of ${utils.escapeHtml(body.url)}?<br><br>` +
        "<strong>This Pi-hole's settings, lists and password are replaced. This cannot be undone.</strong>",
      title: "Confirmation required",
      confirm() {
        join(body);
      },
      cancel() {
        // nothing to do
      },
      confirmButton: "Yes, join",
      cancelButton: "No, go back",
      post: true,
      confirmButtonClass: "btn-danger",
      cancelButtonClass: "btn-secondary",
      dialogClass: "modal-dialog",
    });
  });
}

function leave() {
  const go = document.querySelector("#leave-go");
  go.disabled = true;
  api("/cluster/leave", { method: "POST" }, "Error while leaving the cluster")
    .then(answer => {
      if (answer?.leaving !== true) {
        return;
      }

      if (answer.restarting) {
        utils.showAlert("info", "", "Leaving the cluster", "Pi-hole is restarting");
      } else if (answer.peers_told === false) {
        // Clustering never started here, so nobody was told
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
    $.confirm({
      text: "Are you sure you want to leave the cluster?",
      title: "Confirmation required",
      confirm: leave,
      cancel() {
        // nothing to do
      },
      confirmButton: "Yes, leave",
      cancelButton: "No, go back",
      post: true,
      confirmButtonClass: "btn-danger",
      cancelButtonClass: "btn-secondary",
      dialogClass: "modal-dialog",
    });
  });
}

async function refresh() {
  const [status, config] = await Promise.all([api("/cluster/status"), api("/config/cluster")]);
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

  const pin = cluster.node.pin;
  document.querySelector("#pin-card").hidden = !pin;
  document.querySelector("#node-pin").textContent = pin ?? "";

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
  refresh();
  refreshTimer = setInterval(refresh, 5000);
  addEventListener("beforeunload", () => clearInterval(refreshTimer));
});
