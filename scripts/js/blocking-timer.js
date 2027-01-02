/* Pi-hole: A black hole for Internet advertisements
 *  (c) 2026 Pi-hole, LLC (https://pi-hole.net)
 *  Network-wide ad blocking via your own hardware.
 *
 *  This file is copyright under the latest version of the EUPL.
 *  Please see LICENSE file for your rights under this license. */

/* global utils:false, moment:false, apiFailure:false, changeBlocking:false, checkBlocking:false */
/* exported clientTimerButton, renderBlockingTimers */

"use strict";

// One full turn of the dial is one hour or one minute, divided into 60 steps
const DIAL_UNITS = {
  hours: { step: 60, labels: ["h", "min"], shortcuts: [1800, 3600, 7200, 28_800] },
  minutes: { step: 1, labels: ["min", "sec"], shortcuts: [30, 60, 300, 900] },
};
const DIAL_MAX_TURNS = 999;
const dialUnitKey = "blocking-timer-unit";

let dialUnit = DIAL_UNITS.minutes;
let dialSeconds = 300;
let timerClient = null;
let timerDomain = null;
let clientTimers = new Set();

function formatDuration(seconds) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return [h && h + " h", m && m + " min", s && s + " sec"].filter(Boolean).join(" ");
}

function clientLabel(client, name) {
  return name ? name + " (" + client + ")" : client;
}

function setDial(seconds, keepInputs = false) {
  const { step } = dialUnit;
  const turn = 60 * step;
  dialSeconds = Math.min(Math.round(seconds / step) * step, (DIAL_MAX_TURNS + 1) * turn - step);

  const steps = (dialSeconds % turn) / step;
  if (!keepInputs) {
    $("#dial-major").val(Math.floor(dialSeconds / turn));
    $("#dial-minor").val(String(steps).padStart(2, "0"));
  }

  // Completed turns stay visible behind the current one
  $("#blocking-dial .dial-turns").prop("style").opacity = dialSeconds >= turn ? 0.35 : 0;
  $("#blocking-dial .dial-arc").attr("stroke-dasharray", (steps || (dialSeconds && 60)) + " 60");
  $("#blocking-dial .dial-knob").attr("transform", `rotate(${steps * 6} 120 120)`);

  const duration = formatDuration(dialSeconds);
  $("#pihole-disable-custom").text(
    (timerDomain ? "Allow" : "Disable blocking") + (duration && " for " + duration)
  );
  $("#blocking-on").text("Enable blocking" + (duration && " for " + duration));
  $("#blocking-form [type=submit]").prop("disabled", dialSeconds === 0);
  showDialEnd();
}

function showDialEnd() {
  const end = moment().add(dialSeconds, "seconds");
  const days = end.clone().startOf("day").diff(moment().startOf("day"), "days");
  const day = days === 0 ? "" : days === 1 ? "tomorrow " : end.format("MMM D, ");
  $("#dial-end").text("Ends " + day + end.format("HH:mm"));
}

function setDialUnit(name) {
  dialUnit = DIAL_UNITS[name] ?? DIAL_UNITS.minutes;
  $("#dial-" + (dialUnit === DIAL_UNITS.hours ? "hours" : "minutes")).prop("checked", true);
  const [major, minor] = dialUnit.labels;
  $("#dial-major-label").text(major);
  $("#dial-minor-label").text(minor);
  $("#dial-shortcuts")
    .empty()
    .append(
      dialUnit.shortcuts.map(seconds =>
        $("<button>", {
          type: "button",
          class: "btn btn-sm btn-outline-secondary",
          text: formatDuration(seconds),
        }).on("click", () => setDial(seconds))
      )
    );
  setDial(Math.max(dialSeconds, dialUnit.step));
}

function initDial() {
  const dial = document.querySelector("#blocking-dial");
  let lastAngle = null;
  let turned = 0;
  let scrolled = 0;

  // Clockwise from the top, null inside the ring where the time is edited
  function angleAt(event, inside) {
    const box = dial.getBoundingClientRect();
    const x = event.clientX - box.left - box.width / 2;
    const y = event.clientY - box.top - box.height / 2;
    return !inside && Math.hypot(x, y) < box.width * 0.34
      ? null
      : (Math.atan2(x, -y) * 180) / Math.PI;
  }

  // The shorter way around, so the dial can be turned any number of times
  function turnTo(angle) {
    turned += ((angle - lastAngle + 540) % 360) - 180;
    lastAngle = angle;
    setDial(Math.max(1, Math.round(turned / 6)) * dialUnit.step);
  }

  dial.addEventListener("pointerdown", event => {
    const angle = angleAt(event, false);
    if (angle === null || event.button !== 0) {
      return;
    }

    event.preventDefault();
    document.activeElement?.blur();
    dial.setPointerCapture(event.pointerId);
    dial.classList.add("dial-turning");
    turned = (dialSeconds / dialUnit.step) * 6;
    lastAngle = turned % 360;
    turnTo(angle);
  });
  dial.addEventListener("pointermove", event => {
    if (lastAngle !== null) {
      turnTo(angleAt(event, true));
    }
  });
  dial.addEventListener("lostpointercapture", () => {
    lastAngle = null;
    dial.classList.remove("dial-turning");
  });

  // One notch of a mouse wheel moves to the next long mark
  dial.addEventListener(
    "wheel",
    event => {
      event.preventDefault();
      scrolled -= event.deltaY * (event.deltaMode === 0 ? 1 : 33);
      const notches = Math.trunc(scrolled / 60);
      if (notches !== 0) {
        scrolled = 0;
        const mark = 5 * dialUnit.step;
        const from = notches > 0 ? Math.floor(dialSeconds / mark) : Math.ceil(dialSeconds / mark);
        setDial(Math.max(dialUnit.step, (from + Math.sign(notches)) * mark));
      }
    },
    { passive: false }
  );

  $("#dial-major, #dial-minor")
    .on("focus", event => event.currentTarget.select())
    .on("input", () => {
      const [major, minor] = ["#dial-major", "#dial-minor"].map(id =>
        Number($(id).val().replaceAll(/\D/gu, ""))
      );
      setDial((major * 60 + minor) * dialUnit.step, true);
    })
    .on("change", () => setDial(dialSeconds));
}

// Neither part can contain a space
function timerKey(client, domain) {
  return domain ? client + " " + domain : client;
}

// DataTables rebuilds rows independently of the blocking status poll
function updateClientTimer(button) {
  const { clientTimer, domainTimer, label } = button.dataset;
  const active = clientTimers.has(timerKey(clientTimer, domainTimer));
  button.title = domainTimer
    ? (active ? "Allowed: " : "Allow ") + domainTimer + " for " + label
    : (active ? "Active blocking timer for " : "Set blocking timer for ") + label;
  button.setAttribute("aria-label", button.title);
  button.firstElementChild.className = active
    ? "fa-solid fa-clock text-primary-emphasis"
    : "far fa-clock";
}

function clientTimerButton(client, name, domain = null) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "btn btn-link btn-xs text-body-secondary me-1";
  button.dataset.clientTimer = client;
  button.dataset.label = clientLabel(client, name);
  if (domain) {
    button.dataset.domainTimer = domain;
  }

  button.append(document.createElement("i"));
  updateClientTimer(button);
  button.addEventListener("click", event => {
    // Don't select the client or close the query details
    event.stopPropagation();
    $("#customDisableModal")
      .one("hidden.bs.modal", () => button.focus())
      .modal("show", button);
  });
  return button;
}

// Show the state reported by FTL. Returns the entries counting down
function renderBlockingTimers({ blocking, timer, overrides = [], allowances = [] }) {
  const rules = [...overrides, ...allowances];
  clientTimers = new Set(
    rules.filter(rule => rule.client).map(rule => timerKey(rule.client, rule.domain))
  );
  for (const button of document.querySelectorAll("[data-client-timer]")) {
    updateClientTimer(button);
  }

  $("#blocking-timers").prop("hidden", rules.length === 0);
  $("#blocking-count").text(rules.length);

  const offForEveryone = blocking === "disabled" && timer === null;
  $("#blocking-off").prop("hidden", !offForEveryone);
  $("#blocking-form").prop("hidden", offForEveryone);
  // Enabling only makes a difference while blocking is paused for others
  const paused = blocking !== "enabled" || overrides.some(rule => !rule.blocking);
  $("#blocking-on").data("paused", paused);
  updateEnableButton();
  showDialEnd();

  // Keep the focused Cancel button through a periodic refresh, even if
  // an expired timer changed the order of the rows.
  const focus = $("#blocking-list button:focus").attr("aria-label");
  const list = $("#blocking-list").empty();
  const deadlines = [];
  const timers = rules.filter(
    rule =>
      (!timerClient || rule.client === timerClient) && (!timerDomain || rule.domain === timerDomain)
  );
  if (!timerClient && timer !== null) {
    timers.unshift({ blocking: blocking === "enabled", timer });
  }

  for (const { client, group, domain, name, blocking: enabled, timer: duration } of timers) {
    const target = client ? { client, domain } : group ? { group } : {};
    const who = client ? clientLabel(client, name) : group ? "Group " + group : "Everyone";
    const label = domain ? domain + " for " + who : who;
    const row = $("<li>", {
      class: "list-group-item d-flex align-items-center gap-2 px-0",
    }).appendTo(list);
    const detail = $("<div>", { class: "flex-grow-1 text-break" }).appendTo(row);
    $("<strong>").text(label).appendTo(detail);
    const state = $("<div>", { class: "small text-body-secondary" }).appendTo(detail);
    state.text(domain ? "Allowed " : enabled ? "Enabled " : "Disabled ");
    const remaining = $("<span>").appendTo(state);
    if (duration === null) {
      remaining.text("until canceled");
    } else {
      deadlines.push({ remaining, duration });
    }

    const cancel = $("<button>", {
      type: "button",
      class: "btn btn-sm btn-outline-primary",
      text: "Cancel",
    })
      .attr("aria-label", "Cancel timer for " + label)
      .on("click", () => changeBlocking({ ...target, blocking: null }))
      .appendTo(row);
    if (cancel.attr("aria-label") === focus) {
      cancel[0].focus({ preventScroll: true });
    }
  }

  return deadlines;
}

function updateEnableButton() {
  const everyone = !timerClient && $("#target-everyone").is(":checked");
  const useless = everyone || timerDomain || !$("#blocking-on").data("paused");
  $("#blocking-on").toggleClass("d-none", Boolean(useless));
}

function selectedTarget() {
  if (timerClient) {
    return { client: timerClient, domain: timerDomain ?? undefined };
  }

  const scope = $("[name=blocking-scope]:checked").val();
  if (scope === "everyone") {
    return {};
  }

  return scope === "me"
    ? { client: $("#target-me").data("client") }
    : { [scope]: $("#blocking-" + scope).val() };
}

function showTargetInputs() {
  const scope = $("[name=blocking-scope]:checked").val();
  $("#blocking-group").prop("hidden", scope !== "group");
  $("#blocking-client").prop("hidden", scope !== "client");
  updateEnableButton();
}

// Keep the selection if the list is replaced while the dialog is in use
function fillTargets(scope, targets) {
  const select = $("#blocking-" + scope);
  const selected = select.val();
  const options = [...targets].map(([value, label]) => new Option(label, value));
  options.sort((a, b) => a.text.localeCompare(b.text, undefined, { numeric: true }));
  select.empty().append(options);
  if (targets.has(selected)) {
    select.val(selected);
  }

  $(`#target-${scope}, [for=target-${scope}]`).prop("hidden", targets.size === 0);
}

function loadTargets() {
  const api = document.body.dataset.apiurl;
  $.when(
    $.get(api + "/groups"),
    $.get(api + "/clients"),
    $.get(api + "/stats/top_clients?count=1000")
  )
    .done(([{ groups }], [{ clients }], [{ clients: active }]) => {
      fillTargets("group", new Map(groups.map(({ name }) => [name, name])));

      // Offer the devices using Pi-hole along with the configured clients
      const devices = active.filter(({ ip }) => ip !== "0.0.0.0" && ip !== "::");
      fillTargets(
        "client",
        new Map([
          ...devices.map(({ ip, name }) => [ip, clientLabel(ip, name)]),
          ...clients.map(({ client, name, comment }) => [
            client,
            clientLabel(client, name || comment),
          ]),
        ])
      );

      // The browser's own address, only offered if this device asks Pi-hole
      const source = $("#advanced-info-data");
      const [forwarded] = utils.base64ToString(source.attr("data-xff")).split(",", 1);
      const own = (forwarded.trim() || source.attr("data-client-ip")).replaceAll(/[[\]]/gu, "");
      $("#target-me").data("client", own);
      $("#target-me, [for=target-me]").prop(
        "hidden",
        devices.every(({ ip }) => ip !== own)
      );
    })
    .fail(data => {
      apiFailure(data);
      $("#blocking-error").text("Could not load the groups and clients.");
    });
}

$("#customDisableModal")
  .on("show.bs.modal", event => {
    $("#blocking-error, #blocking-list").empty();
    $("#blocking-form")[0].reset();
    // Keep a copy of the exact identifier even if the live query row disappears
    const { clientTimer, domainTimer, label } = event.relatedTarget?.dataset ?? {};
    timerClient = clientTimer ?? null;
    timerDomain = domainTimer ?? null;
    $("#customDisableModalLabel").text(
      (timerDomain ? "Allow " + timerDomain : "Blocking timer") +
        (timerClient ? " for " + label : "")
    );
    $("#blocking-targets").prop("hidden", Boolean(timerClient));
    dialSeconds = 300;
    setDialUnit(localStorage.getItem(dialUnitKey));
    showTargetInputs();
    if (!timerClient) {
      loadTargets();
    }

    checkBlocking();
  })
  .on("hidden.bs.modal", () => {
    timerClient = null;
    timerDomain = null;
  });

$("[name=blocking-scope]").on("change", showTargetInputs);

$("[name=dial-unit]").on("change", event => {
  localStorage.setItem(dialUnitKey, event.currentTarget.value);
  setDialUnit(event.currentTarget.value);
});

$("#blocking-off button").on("click", () => changeBlocking({ blocking: true }));

$("#blocking-form").on("submit", event => {
  event.preventDefault();
  changeBlocking(
    {
      ...selectedTarget(),
      blocking: event.originalEvent.submitter?.id === "blocking-on",
      timer: dialSeconds,
    },
    () => $("#customDisableModal").modal("hide")
  );
});

initDial();
