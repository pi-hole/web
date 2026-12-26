/* Pi-hole: A black hole for Internet advertisements
 *  (c) 2026 Pi-hole, LLC (https://pi-hole.net)
 *  Network-wide ad blocking via your own hardware.
 *
 *  This file is copyright under the latest version of the EUPL.
 *  Please see LICENSE file for your rights under this license. */

/* global dnsTraffic:false, dnsInsights:false */
"use strict";

// Response codes and routing evidence answer different questions. In
// particular, an NXDOMAIN from the right server can be entirely normal.
globalThis.dnsFailures = (function () {
  const { known, read, number } = dnsTraffic;
  const normalize = name => name.toLowerCase().replace(/\.$/u, "");
  const within = (name, zone) => zone && (name === zone || name.endsWith("." + zone));
  const missingName = q => q.reply.type === "NXDOMAIN";

  function route(q, config) {
    const name = normalize(q.domain);
    const rules = (config.revServers ?? [])
      .map(rule => rule.split(","))
      .filter(r => r[0] === "true" && r[3] && within(name, normalize(r[3])))
      .toSorted((a, b) => b[3].length - a[3].length);
    const matching = rules.filter(r => r[3].length === rules[0][3].length);
    const hit = matching.find(r => q.upstream === r[2] || q.upstream === r[2] + "#53");
    const zone = normalize(config.domain?.name ?? "");
    const local =
      within(name, zone) ||
      ["home.arpa", "lan", "home", "internal", "fritz.box"].some(suffix => within(name, suffix));
    const external =
      q.upstream &&
      dnsInsights.serverLocation({ endpoint: q.upstream.split("#", 1)[0] }) === "external";
    return { name, hit, rule: matching[0], local, external };
  }

  function explain(q, config) {
    const { name, hit, rule, local, external } = route(q, config);
    if (q.dnssec === "BOGUS") {
      if (dnsTraffic.keyQuery(q)) {
        return [
          "Internal DNSSEC check failed",
          "Check that the upstream returns complete DNSSEC proofs.",
        ];
      }

      return ["DNSSEC validation failed", "Check the system clock and the upstream."];
    }

    if (!missingName(q) && !q.upstream && config.upstreams?.length === 0 && !rule) {
      return ["No general upstream configured", "Add an upstream in the DNS settings."];
    }

    if (q.type === "PTR") {
      return missingName(q)
        ? ["No reverse record", "Normal unless this address should have a name."]
        : ["Reverse lookup failed", "Check the server for this address range."];
    }

    if (hit) {
      return missingName(q)
        ? [
            "Local resolver reported no such name",
            `${hit[2]} does not know this name. Check its local records.`,
          ]
        : [
            "Conditional resolver returned an error",
            `${hit[2]} returned an error. Check its logs.`,
          ];
    }

    return checkZone(q, config, { name, rule, local, external });
  }

  function checkZone(q, config, { name, rule, local, external }) {
    if (within(name, "local")) {
      return ["Multicast name", "Names ending in .local usually use multicast DNS."];
    }

    if (!name.includes(".")) {
      if (external && q.status === "FORWARDED") {
        return [
          "Short name sent outside the network",
          "Check the device's search domain and local records.",
        ];
      }

      return ["Single-label hostname", "Check the device's search domain."];
    }

    if ((local || rule) && external && q.status === "FORWARDED") {
      if (rule) {
        return [
          "Check the forwarding destination",
          `The rule for ${rule[3]} points to ${rule[2]}.`,
        ];
      }

      if (Array.isArray(config.revServers)) {
        return [
          "Possible missing local route",
          "No conditional forwarding rule matches this local name.",
        ];
      }
    }

    if (missingName(q)) {
      return ["Name not found", "Check the spelling."];
    }

    return ["Resolver error", "Check the upstream server."];
  }

  // Fetch failures separately on busy systems so successes cannot crowd out
  // recent failures. Deduplicate validation failures that also returned SERVFAIL.
  async function failures(range, data) {
    if (!data.partial) {
      return { rows: data.rows, partial: false };
    }

    const pages = await Promise.all(
      [{ reply: "SERVFAIL" }, { reply: "REFUSED" }, { dnssec: "BOGUS" }, { reply: "NXDOMAIN" }].map(
        async filter => read({ ...range, ...filter })
      )
    );
    const byId = new Map(pages.flatMap(page => page.rows).map(q => [q.id, q]));
    return {
      rows: Array.from(byId.values(), item => item),
      partial: pages.some(page => page.partial),
    };
  }

  function groups(rows, config) {
    const results = new Map();
    for (const q of rows.toSorted((a, b) => b.time - a.time)) {
      if (
        !known(q.domain) ||
        (!dnsTraffic.visible(q.client.ip) && !(dnsTraffic.keyQuery(q) && q.dnssec === "BOGUS")) ||
        (!missingName(q) && !dnsTraffic.failed(q))
      ) {
        continue;
      }

      if (
        !["FORWARDED", "CACHE", "CACHE_STALE", "IN_PROGRESS", "SPECIAL_DOMAIN", "UNKNOWN"].includes(
          q.status
        )
      ) {
        continue;
      }

      const [reason, advice] = explain(q, config);
      const group = results.get(reason) ?? { reason, items: [] };
      group.items.push({ q, advice });
      results.set(reason, group);
    }

    return Array.from(results.values(), item => item);
  }

  function examples(items, range, link, { element, hint }) {
    const entries = [];
    const seen = new Set();
    for (const { q, advice } of items) {
      if (seen.has(q.domain)) {
        continue;
      }

      seen.add(q.domain);
      const time = new Date(q.time * 1000).toLocaleString();
      const source =
        q.upstream ??
        (["CACHE", "CACHE_STALE"].includes(q.status) ? "Cache" : "No upstream recorded");
      const row = element("section", undefined, "dns-note");
      row.append(
        element("strong", q.domain + " · " + q.type + " · " + q.reply.type),
        hint(`${time} · ${dnsTraffic.keyQuery(q) ? "Internal" : q.client.ip} · ${source}`),
        element("p", advice, "mb-1"),
        link("View this name", { ...range, domain: q.domain, client_ip: q.client.ip })
      );
      entries.push(row);
      if (entries.length === 3) {
        break;
      }
    }

    return entries;
  }

  async function render(ui, range, data, { rules, link }) {
    const { title, hint, more } = ui;
    const heading = title("Recent DNS failures");
    try {
      const config = { revServers: rules };
      const requests = ["domain", "upstreams"].map(async key => {
        try {
          const result = await $.getJSON(document.body.dataset.apiurl + "/config/dns/" + key);
          config[key] = result.config.dns[key];
        } catch {
          // Missing configuration access is never evidence of a missing rule.
        }
      });
      const [page] = await Promise.all([failures(range, data), ...requests]);
      const results = groups(page.rows, config);
      const parts = [heading, hint("Grouped by likely cause.")];
      if (page.partial) {
        parts.push(hint("Newest 1,000 matches per type only."));
      }

      if (results.length === 0) {
        parts.push(hint("No recent failures."));
      }

      for (const { reason, items } of results) {
        const entries = examples(items, range, link, ui);
        parts.push(more(reason + " · " + number(items.length), ...entries));
      }

      return parts;
    } catch {
      return [heading, hint("Could not load recent failures.")];
    }
  }

  return { render, groups, explain };
})();
