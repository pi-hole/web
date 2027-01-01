/* Pi-hole: A black hole for Internet advertisements
 *  (c) 2026 Pi-hole, LLC (https://pi-hole.net)
 *  Network-wide ad blocking via your own hardware.
 *
 *  This file is copyright under the latest version of the EUPL.
 *  Please see LICENSE file for your rights under this license. */

/* global dnsTraffic:false, dnsInsights:false, utils:false */
"use strict";

globalThis.dnsDiagnostics = (function () {
  const { ms, percent } = dnsInsights;
  const { number, clock, timed } = dnsTraffic;
  const replyLabel = q => (q.dnssec === "TRUNCATED" ? "Truncated UDP reply" : q.reply.type);
  const stamp = t => new Date(t * 1000).toLocaleString();
  const clientLabel = c => (c.name ? c.name + " (" + c.ip + ")" : c.ip);

  // Accept a pasted URL, but never send its path or query string to Pi-hole.
  function hostname(value) {
    const input = value.trim();
    if (!input) {
      return "";
    }

    try {
      const url = new URL(/^https?:\/\//iu.test(input) ? input : "https://" + input);
      const host = url.hostname.replace(/\.$/u, "");
      if (
        !url.username &&
        !url.password &&
        host.length <= 253 &&
        host.split(".").every(label => /^[\w-]{1,63}$/u.test(label))
      ) {
        return host;
      }
    } catch {
      // Report invalid input next to the field.
    }
  }

  function controls(element, changed) {
    const box = element("details", undefined, "mt-2");
    box.append(element("summary", "Filter by client or domain", "small"));
    const panel = element("div", undefined, "dns-scope mt-2");
    box.append(panel);
    const client = element("input", undefined, "form-control form-control-sm");
    const domain = element("input", undefined, "form-control form-control-sm");
    const list = element("datalist");
    list.id = "dns-available-clients";
    client.setAttribute("list", list.id);
    client.placeholder = "All clients";
    domain.placeholder = "All domains";
    const field = (title, input) => {
      const label = element("label", title, "small");
      input.autocomplete = "off";
      input.spellcheck = false;
      input.addEventListener("input", () => {
        input.setCustomValidity("");
        changed();
      });
      label.append(input);
      return label;
    };

    const reset = element("button", "Clear filters", "btn btn-sm btn-link");
    reset.type = "button";
    reset.addEventListener("click", () => {
      for (const input of [client, domain]) {
        input.value = "";
        input.setCustomValidity("");
      }

      changed();
    });
    panel.append(field("Client IP", client), field("Domain or URL", domain), reset, list);
    const addClients = items => {
      const addresses = new Set(Array.from(list.options, o => o.value));
      for (const c of items) {
        if (
          addresses.has(c.ip) ||
          !dnsTraffic.visible(c.ip) ||
          c.ip === "::1" ||
          c.ip.startsWith("127.")
        ) {
          continue;
        }

        list.append(new Option(c.name || c.ip, c.ip));
        addresses.add(c.ip);
      }
    };

    client.addEventListener(
      "focus",
      async () => {
        try {
          const result = await $.getJSON(
            document.body.dataset.apiurl + "/stats/top_clients?count=1000"
          );
          addClients(result.clients);
        } catch {
          // Users can always enter the address directly.
        }
      },
      { once: true }
    );
    function filters() {
      const ip = client.value.trim();
      if (ip && !utils.validateIPv4(ip) && !utils.validateIPv6(ip)) {
        client.setCustomValidity("Enter an IP address.");
        client.reportValidity();
        return;
      }

      const host = hostname(domain.value);
      if (host === undefined) {
        domain.setCustomValidity("Enter a domain or URL.");
        domain.reportValidity();
        return;
      }

      domain.value = host;
      return { ...(ip && { client_ip: ip }), ...(host && { domain: host }) };
    }

    return { panel: box, client, domain, reset, filters, addClients };
  }

  function diagnosis(m, client) {
    if (m.partial) {
      return "Only part of this period is in the Query Log.";
    }

    if (!m.records) {
      return "No matching queries. The device may bypass Pi-hole.";
    }

    if (m.failed || m.pending) {
      return `${number(m.failed)} failed and ${number(m.pending)} got no reply.`;
    }

    if (m.blocked) {
      return `${number(m.blocked)} requests were blocked.`;
    }

    if (m.negative && m.findings?.groups.length === 0) {
      return "Some names were not found. See the Query Log.";
    }

    if (m.negative) {
      return `${number(m.negative)} replies said the name does not exist.`;
    }

    if (m.slow) {
      return `${number(m.slow)} of ${number(m.count)} lookups took over 100 ms.`;
    }

    if (!m.count || !m.addresses) {
      return "No address answer found.";
    }

    const timing = m.max_ms ? ` The slowest lookup took ${ms(m.max_ms)}.` : "";
    const next = client
      ? " Try another browser on this device, then another device."
      : " Select the device to narrow it down.";
    return "DNS looks fine." + timing + " The delay is likely elsewhere." + next;
  }

  function deviceSummary(m) {
    if (!m.records || m.partial || m.failed || m.pending) {
      return diagnosis(m);
    }

    if (!m.count) {
      return "No timed lookups.";
    }

    return `${number(m.slow)} of ${number(m.count)} lookups took over 100 ms.`;
  }

  function paths({ table, hint }, m) {
    const row = (name, total, slow, p95) => [
      name,
      total,
      slow,
      total ? percent(slow, total) : "—",
      total ? ms(p95) : "—",
    ];
    const forwarded = m.count - m.cached;
    const slow = m.slow - m.cached_slow;
    return [
      table(
        ["Answer source", "Timed", "Over 100 ms", "Slow share", "Slowest 5%"],
        [
          row("Cache", m.cached, m.cached_slow, m.cached_p95),
          row("Forwarded", forwarded, slow, m.forwarded_p95),
        ]
      ),
      hint(
        forwarded === 0
          ? "All answers came from the cache."
          : slow > 0
            ? `${number(slow)} of ${number(forwarded)} forwarded lookups took over 100 ms.`
            : "Forwarded lookups were fast."
      ),
    ];
  }

  function devices(ui, m, range, { select, link }) {
    const { element, table, sectionWithTitle } = ui;
    const parts = [];
    const sorted = m.clients.toSorted(
      (a, b) => b.failed - a.failed || b.pending - a.pending || b.slow - a.slow || b.count - a.count
    );
    const button = (c, text = "Analyze " + (c.name || c.ip)) => {
      const action = element("button", text, "btn btn-sm btn-link p-0 text-start text-break");
      action.setAttribute("aria-label", "Analyze " + (c.name || c.ip));
      action.type = "button";
      action.addEventListener("click", () => select(c.ip));
      return action;
    };

    const bursts = sorted.filter(c => c.burst).toSorted((a, b) => b.burst - a.burst);
    for (const c of bursts.slice(0, 3)) {
      const box = element("section", undefined, "dns-note");
      const until = Math.min(range.until, c.start + 60);
      box.append(
        element("strong", "Slow lookups across domains · " + clientLabel(c)),
        element(
          "p",
          `${number(c.burst)} slow lookups for ${number(c.names)} names within one minute, from ${stamp(c.start)}.`,
          "mb-1"
        ),
        link("View this minute", { client_ip: c.ip, from: c.start, until })
      );
      if (!range.client_ip) {
        box.append(button(c));
      }

      parts.push(box);
    }

    const affected = sorted.filter(c => c.slow || c.failed || c.pending);
    if (!range.client_ip && affected.length > 0) {
      const top = affected.slice(0, 10);
      parts.push(
        sectionWithTitle(
          "Clients with problems",
          table(
            ["Client", "Timed", "Slow", "Failed", "No reply", "Blocked"],
            top.map(c => [
              button(c, clientLabel(c)),
              c.count,
              c.slow,
              c.failed,
              c.pending,
              c.blocked,
            ])
          )
        )
      );
    }

    return parts;
  }

  function nearby({ sectionWithTitle, hint, table }, range, { anchor, nearby: others }, link) {
    if (!anchor) {
      return [];
    }

    const scope = {
      client_ip: anchor.client.ip,
      from: Math.max(range.from, Math.floor(anchor.time) - 5),
      until: Math.min(range.until, Math.floor(anchor.time) + 6),
    };
    const items = [hint(`Other names ${scope.client_ip} asked for around ${clock(anchor.time)}.`)];
    if (others.length > 0) {
      items.push(
        table(
          ["Time", "Nearby name", "Type", "Status", "Reply"],
          others.map(q => [
            clock(q.time),
            q.domain,
            q.type,
            q.status === "CACHE_STALE" ? "Cache optimizer" : q.status,
            replyLabel(q),
          ])
        )
      );
    } else {
      items.push(hint("No other names."));
    }

    return [
      sectionWithTitle(
        "Nearby queries on this device",
        ...items,
        link("View surrounding queries", scope)
      ),
    ];
  }

  async function evidence(ui, range, data, link) {
    const { element, hint, table } = ui;
    const parts = [];
    if (range.client_ip || range.domain) {
      const scoped = [range.client_ip, range.domain].filter(Boolean).join(" · ");
      const box = element("section", undefined, "dns-note");
      box.append(
        element("strong", scoped),
        element(
          "p",
          range.domain ? diagnosis(data.clients, range.client_ip) : deviceSummary(data.clients),
          "mb-1"
        )
      );
      const device = data.device;
      if (device && !device.partial) {
        box.append(
          hint(
            `All lookups of this device: ${number(device.slow)} of ${number(device.count)} slow, ${number(device.failed)} failed.`
          )
        );
      }

      box.append(link("Open matching Query Log", range));
      parts.push(box);
    }

    const { latest } = data.clients.findings;
    if (range.domain && latest?.length) {
      parts.push(
        hint("Latest matching requests."),
        table(
          ["Time", "Client", "Type", "Status", "Reply", "Reply time"],
          latest.map(q => [
            stamp(q.time),
            q.client.ip,
            q.type,
            q.status === "CACHE_STALE" ? "Cache optimizer" : q.status,
            replyLabel(q),
            timed(q) ? ms(q.reply.time * 1000) : "—",
          ])
        ),
        ...nearby(ui, range, data.clients.findings, link)
      );
    }

    return parts;
  }

  function liveWatch({ element, table, hint }, filters, link, now) {
    const panel = element("div");
    const toggle = element("button", "Watch live", "btn btn-sm btn-outline-secondary");
    toggle.type = "button";
    const state = element("span", undefined, "small ms-2");
    const last = element("div");
    panel.append(toggle, state, hint("Shows lookups still waiting after 4 seconds."), last);
    let watch;

    function stop(clear = true) {
      watch?.abort();
      watch = undefined;
      toggle.textContent = "Watch live";
      state.textContent = clear ? "" : "Watch stopped.";
      if (clear) {
        last.replaceChildren();
      }
    }

    async function poll(signal, scope, end) {
      if (signal.aborted) {
        return;
      }

      if (!panel.isConnected || document.hidden || !panel.closest(".tab-pane.active")) {
        stop();
        return;
      }

      const at = now();
      if (at >= end) {
        stop(false);
        return;
      }

      const range = { ...scope, from: Math.floor(at - 30), until: Math.ceil(at - 4) };
      try {
        const page = await $.getJSON(
          document.body.dataset.apiurl + "/stats/dns/waiting?" + new URLSearchParams(scope)
        );
        if (signal.aborted) {
          return;
        }

        const rows = page.findings.waiting ?? [];
        state.textContent = page.hidden
          ? "Hidden by privacy settings."
          : `${clock(page.now)} · ${page.partial ? "At least " : ""}${number(page.count)} waiting`;
        if (rows.length > 0) {
          last.replaceChildren(
            hint(`Seen at ${clock(at)}. They may have finished since.`),
            table(
              ["Device", "Name", "Type", "Waiting"],
              rows
                .slice(0, 5)
                .map(q => [q.client.ip, q.domain, q.type, `${Math.floor(page.now - q.time)} s`])
            ),
            link("Check replies", { ...range, until: Math.ceil(at) })
          );
        }
      } catch {
        if (!signal.aborted) {
          stop();
          state.textContent = "Could not read the Query Log.";
        }

        return;
      }

      setTimeout(() => poll(signal, scope, end), 1000);
    }

    toggle.addEventListener("click", () => {
      if (watch) {
        stop(false);
        return;
      }

      const scope = filters();
      if (!scope) {
        return;
      }

      last.replaceChildren();
      watch = new AbortController();
      const { signal } = watch;
      document.addEventListener("visibilitychange", stop, { signal });
      document.querySelector("#traffic-tab").addEventListener("hide.bs.tab", stop, { signal });
      toggle.textContent = "Stop watching";
      state.textContent = "Checking...";
      poll(signal, scope, now() + 120);
    });
    return { panel, stop };
  }

  return { hostname, controls, diagnosis, paths, devices, evidence, liveWatch };
})();
