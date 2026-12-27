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

  // Only identify a conditional forwarder when all visible matches used
  // the same rule. The resolver for an internal key check can be different.
  function forwardingAdvice(queries, config) {
    const [first] = queries;
    if (!first || queries.some(q => !(known(q.domain) && q.upstream && !dnsTraffic.keyQuery(q)))) {
      return "";
    }

    const { hit } = route(first, config);
    if (!hit || queries.some(q => route(q, config).hit?.join(",") !== hit.join(","))) {
      return "";
    }

    return queries.every(q => q.reply.type === "SERVFAIL")
      ? ` These used the forwarding rule for ${hit[3]}. ${hit[2]} could not answer them. Check that these names still exist there.`
      : ` These used the forwarding rule for ${hit[3]}. Check that ${hit[2]} still serves it.`;
  }

  function explain(q, config) {
    const { name, hit, rule, local, external } = route(q, config);
    // A conditional resolver that fails a lookup leaves nothing to validate.
    if (hit && q.dnssec === "BOGUS" && q.reply.type === "SERVFAIL" && !dnsTraffic.keyQuery(q)) {
      return [
        "Local resolver could not answer",
        `${hit[2]} returned an error. Check that this name still exists there.`,
      ];
    }

    if (q.dnssec === "BOGUS") {
      if (dnsTraffic.keyQuery(q)) {
        return [
          "Internal DNSSEC check failed",
          "Check that the upstream returns complete DNSSEC proofs.",
        ];
      }

      return [
        "DNSSEC validation failed",
        "Check the server's errors first, then the system clock.",
      ];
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

      const zones = [
        ...new Set(
          (config.revServers ?? [])
            .map(r => r.split(","))
            .filter(r => r[0] === "true" && r[3])
            .map(r => normalize(r[3]))
        ),
      ];
      return [
        "Single-label hostname",
        zones.length === 1
          ? `Add ${zones[0]} to this device's search domains.`
          : "Check the device's search domain.",
      ];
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

  // Coalesced requests can share a failed reply without recording an
  // upstream. Require a corresponding forward before grouping them.
  function suffixRoute(q, rows, config) {
    if (q.status === "FORWARDED") {
      return route(q, config).hit;
    }

    if (q.status === "IN_PROGRESS" && !q.upstream) {
      const forward = rows.find(
        other =>
          other.status === "FORWARDED" &&
          other.domain === q.domain &&
          other.client.ip === q.client.ip &&
          other.type === q.type &&
          other.reply.type === q.reply.type &&
          q.time >= other.time &&
          q.time - other.time <= 1
      );
      if (forward) {
        return route(forward, config).hit;
      }
    }
  }

  // A suffix alone is weak evidence. Require both the recorded route and
  // a successful address lookup on the same client, in either order.
  async function searchSuffixes(rows, data, config, range) {
    const matches = new Map();
    if (!config.revServers?.length) {
      return matches;
    }

    const extra = new Map();
    const checks = [];
    for (const q of rows.toSorted((a, b) => b.time - a.time)) {
      if (
        !dnsTraffic.remote(q) ||
        !known(q.domain) ||
        !["A", "AAAA", "HTTPS"].includes(q.type) ||
        !(missingName(q) || dnsTraffic.failed(q))
      ) {
        continue;
      }

      const hit = suffixRoute(q, rows, config);
      if (!hit) {
        continue;
      }

      const base = normalize(q.domain).slice(0, -normalize(hit[3]).length - 1);
      if (!base.includes(".")) {
        continue;
      }

      const paired = other =>
        other.client.ip === q.client.ip &&
        Math.abs(other.time - q.time) <= 1 &&
        known(other.domain) &&
        normalize(other.domain) === base &&
        ["A", "AAAA"].includes(other.type) &&
        ["CACHE", "CACHE_STALE", "FORWARDED"].includes(other.status) &&
        other.reply.type === "IP" &&
        !dnsTraffic.failed(other);
      const record = () =>
        matches.set(
          q,
          `The device also got an address for ${base}, so it probably added its search domain ${hit[3]}. Usually harmless.`
        );
      if (data.rows.some(other => paired(other))) {
        record();
      } else if (data.partial || range.domain) {
        // Busy logs and exact-name filters can hide the successful lookup.
        // Bound the extra reads even if a device tries many search names.
        const key = base + "/" + q.client.ip;
        if (!extra.has(key) && extra.size < 4) {
          const scope = { ...range, domain: base, client_ip: q.client.ip };
          extra.set(
            key,
            read(scope).catch(() => ({ rows: [] }))
          );
        }

        if (extra.has(key)) {
          checks.push(
            extra.get(key).then(page => {
              if (page.rows.some(other => paired(other))) {
                record();
              }
            })
          );
        }
      }
    }

    await Promise.all(checks);
    return matches;
  }

  function groups(rows, config, suffixes = new Map()) {
    const results = new Map();
    for (const q of rows.toSorted((a, b) => b.time - a.time)) {
      if (
        !known(q.domain) ||
        (!dnsTraffic.visible(q.client.ip) && !(dnsTraffic.keyQuery(q) && q.dnssec === "BOGUS")) ||
        (!missingName(q) && !dnsTraffic.failed(q)) ||
        (dnsTraffic.routine(q) && q.type !== "PTR")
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

      const [reason, advice] = suffixes.has(q)
        ? ["Search domain added", suffixes.get(q)]
        : explain(q, config);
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
      const time =
        Date.now() / 1000 - q.time < 86_400
          ? dnsTraffic.clock(q.time)
          : new Date(q.time * 1000).toLocaleString();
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
    const { title, hint, sectionWithTitle } = ui;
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
      // Short names listed as repeated misses are not repeated in the groups.
      const misses = dnsTraffic.serviceMisses(page.rows, data.rows);
      const listed = new Set(misses.slice(0, 5).map(m => m.first.client.ip + " " + m.first.domain));
      const suffixes = await searchSuffixes(page.rows, data, config, range);
      const results = groups(
        page.rows.filter(q => !listed.has(q.client.ip + " " + q.domain)),
        config,
        suffixes
      );
      const parts = [heading];
      if (results.length > 0) {
        parts.push(hint("Grouped by likely cause."));
      }

      if (page.partial) {
        parts.push(hint("Newest 1,000 matches per type only."));
      }

      if (results.length === 0) {
        parts.push(hint("No recent failures."));
      }

      if (misses.length > 0) {
        parts.push(
          title("Repeated short names with no address"),
          ui.table(
            ["Name", "Device", "Not found", "Repeats every"],
            misses
              .slice(0, 5)
              .map(({ first, count, interval }) => [
                first.domain,
                first.client.ip,
                count,
                interval ? dnsTraffic.span(interval) : "—",
              ])
          ),
          hint(
            "An app keeps asking for a name that doesn't exist. Use the full name, or check that the service runs."
          )
        );
      }

      for (const { reason, items } of results) {
        const entries = examples(items, range, link, ui);
        parts.push(sectionWithTitle(reason + " · " + number(items.length), ...entries));
      }

      return parts;
    } catch {
      return [heading, hint("Could not load recent failures.")];
    }
  }

  const failedChecks = r => r.ds_failed + r.dnskey_failed;
  const sourceName = r =>
    r.upstream
      ? r.host && !r.upstream.includes("://")
        ? r.host + " (" + r.upstream + ")"
        : r.upstream
      : "Unknown resolver";
  const countText = (n, singular, plural = singular + "s") =>
    number(n) + " " + (n === 1 ? singular : plural);

  function noFailedChecks(result, failed) {
    if (failed) {
      result.heading = "DNSSEC validation failed";
      result.text = "No resolver stands out. Check the affected names.";
    } else if (result.missing || result.errors) {
      result.heading = "Some DNSSEC checks did not finish";
      result.text = "Check that the resolver is reachable.";
    }

    return result;
  }

  function severity(total, names, rows) {
    const attempts = dnsInsights.sum(rows, "ds") + dnsInsights.sum(rows, "dnskey");
    return total >= 3 && names >= 3 && total >= attempts * 0.01 ? "warning" : "info";
  }

  // The upstream on the original lookup can differ from the one providing
  // the DS or DNSKEY. Never attribute a validation failure using the former.
  function diagnosis(v) {
    const rows = v.sources.toSorted((a, b) => failedChecks(b) - failedChecks(a));
    const failed = rows.filter(r => failedChecks(r));
    const total = dnsInsights.sum(rows, "ds_failed") + dnsInsights.sum(rows, "dnskey_failed");
    const [first] = failed;
    const missing = dnsInsights.sum(rows, "missing");
    const errors = dnsInsights.sum(rows, "errors");
    const result = { rows, total, missing, errors, level: "info", insecure: 0 };
    if (!total) {
      return noFailedChecks(result, v.failed);
    }

    const names = countText(v.names, "name");
    const kind = failed.every(r => !r.dnskey_failed)
      ? "DS"
      : failed.every(r => !r.ds_failed)
        ? "DNSKEY"
        : "DS or DNSKEY";
    const what = countText(total, "failed " + kind + " check");
    const single = failed.length === 1 && first.upstream;
    const where = single ? " via " + sourceName(first) : "";
    result.text = `${what} across ${names}${where}. `;
    if (v.related) {
      result.heading = "Possibly related DNSSEC checks";
      if (v.names === 1) {
        result.text = `${what} for ${first.example}${where}. `;
      }

      result.text += "This may be a coincidence.";
    } else if (single && first.insecure) {
      result.heading = "DNSSEC checks failed via " + sourceName(first);
      if (v.names === 1) {
        result.text = `${what} for ${first.example}${where}. `;
      }

      result.text +=
        `${countText(first.insecure, "insecure DS reply", "insecure DS replies")}. ` +
        dnsInsights.keyAdvice(true, first.dnskey_failed);
      result.insecure = first.insecure;
      result.level = severity(total, v.names, failed);
    } else if (v.names === 1) {
      result.heading = "Check DNSSEC for " + first.example;
      result.text +=
        failed.length > 1 && failed.every(r => r.upstream)
          ? "Several resolvers failed. Check the zone's signatures."
          : "Check this name's signatures.";
    } else if (single) {
      result.heading = "DNSSEC checks failed via " + sourceName(first);
      result.text =
        `${what} across ${names} through this resolver. ` +
        (first.example ? `Start with ${first.example}. ` : "") +
        dnsInsights.keyAdvice(first.ds_failed, first.dnskey_failed);
      result.level = severity(total, v.names, failed);
    } else if (failed.every(r => r.upstream)) {
      result.heading = "DNSSEC failures span several resolvers";
      result.text += "Check the system clock and network path.";
      result.level = severity(total, v.names, rows);
    } else {
      result.heading = "DNSSEC checks without a known resolver";
      result.text += "Check the Query Log.";
    }

    return result;
  }

  // A repeated failure at one name is useful evidence, even when it
  // doesn't meet the threshold for a resolver-wide warning.
  const showCheck = result => result.level === "warning" || result.insecure >= 3;

  function validationDetails({ hint, table, check }, v, result, automatic) {
    const { rows } = result;
    const reason = v.reasons.map(
      r => countText(r.count, "lookup") + " · " + dnsTraffic.validationReason(r.ede)
    );
    const details = [];
    if (v.failed) {
      details.push(
        hint(`${countText(v.failed, "failed lookup")} outside these checks. Keep DNSSEC enabled.`)
      );
      const unknown = v.failed - dnsInsights.sum(v.reasons, "count");
      if (unknown) {
        reason.push(countText(unknown, "lookup") + " · No specific error recorded.");
      }

      for (const line of reason) {
        details.push(hint(line));
      }
    }

    if (rows.length > 0) {
      const rate = (n, all) =>
        all ? `${number(n)} of ${number(all)} (${dnsInsights.percent(n, all)})` : "—";
      details.unshift(
        table(
          ["Resolver", "DS failures", "DNSKEY failures", "Names", "No reply", "Errors"],
          rows.map(r => [
            sourceName(r),
            rate(r.ds_failed, r.ds),
            rate(r.dnskey_failed, r.dnskey),
            automatic && failedChecks(r) && showCheck(result)
              ? check(
                  r.names,
                  result.level,
                  result.text +
                    (r.last ? " Last failed check at " + dnsTraffic.clock(r.last) + "." : "")
                )
              : r.names,
            r.missing,
            r.errors,
          ]),
          ["No reply", "Errors"]
        )
      );
      if (v.related) {
        details.push(hint("Only checks near the matching lookups."));
      }
    }

    for (const r of rows) {
      if (!r.insecure || automatic || result.insecure) {
        continue;
      }

      details.push(
        hint(
          `${sourceName(r)} · ${countText(r.insecure, "insecure DS reply", "insecure DS replies")}. Check whether it filters DS requests.`
        )
      );
    }

    return details;
  }

  function validationNotice({ insight }, { rows, heading, text, level }, partial) {
    let last = 0;

    for (const r of rows) {
      last = Math.max(last, r.last);
    }

    const when = last ? " Last at " + new Date(last * 1000).toLocaleString() + "." : "";
    return insight(heading, text + when, partial ? "info" : level);
  }

  function validation(ui, data, automatic = false) {
    const v = data?.validation;
    if (!v) {
      return [];
    }

    const { hint, insight, sectionWithTitle } = ui;
    const result = diagnosis(v);
    const { heading } = result;
    const cached = v.cached >= 3 && v.cached > v.failed / 2;
    if (automatic && (data.partial || (!showCheck(result) && !cached))) {
      return [];
    }

    const parts = [];
    if (!automatic) {
      parts.push(ui.title("DNSSEC validation"));
    }

    if (result.heading && !automatic) {
      parts.push(validationNotice(ui, result, data.partial));
    }

    if (cached) {
      parts.push(
        insight(
          "Some DNSSEC failures came from cache",
          `${number(v.cached)} of ${number(v.failed)} failed lookups came from the cache. Check a fresh answer first.`,
          "info"
        )
      );
    }

    const details = validationDetails(ui, v, result, automatic);
    if (details.length === 0 && !heading) {
      return [];
    }

    if (data.partial) {
      details.push(hint("Only part of this period is available."));
    }

    if (!heading && !automatic) {
      return [sectionWithTitle("DNSSEC checks by resolver", ...details)];
    }

    return [...parts, ...details];
  }

  // Client requests for keys are distinct from this resolver's own checks.
  // Show the exact local policy counts, never infer a block from NODATA.
  function blockedChecks(ui, data, automatic = false) {
    const boxes = [];
    for (const b of data?.validation?.blocked ?? []) {
      const recurring = b.count >= 3 && !data.partial;
      if (automatic && !recurring) {
        continue;
      }

      const policy = b.status.startsWith("GRAVITY") ? "Gravity blocked" : "A local rule blocked";
      const client = b.client ? " for " + b.client : "";
      const text = `${policy} ${b.example}${client} at ${dnsTraffic.clock(b.last)}. A validating client needs these replies.`;
      const box = automatic
        ? ui.table(
            ["Record type", "Blocked in the last hour", "Last block"],
            [[b.type, ui.check(b.count, "warning", text), dnsTraffic.clock(b.last)]]
          )
        : ui.insight(
            countText(b.count, "blocked " + b.type + " request"),
            text,
            recurring ? "warning" : "info"
          );
      const link = ui.element("a", "View blocked " + b.type + " requests", "small");
      const filters = { from: data.from, until: data.until, type: b.type, upstream: "blocklist" };
      link.href = document.body.dataset.webhome + "queries?" + new URLSearchParams(filters);
      box.append(link);
      boxes.push(box);
    }

    return boxes;
  }

  async function recent(snapshot, ui) {
    const until = Math.floor(snapshot.now);
    try {
      const params = new URLSearchParams({ from: until - 3600, until, validation: true });
      const evidence = await $.getJSON(
        document.body.dataset.apiurl + "/stats/dns/impact?" + params
      );
      const parts = [...blockedChecks(ui, evidence, true), ...validation(ui, evidence, true)];
      return parts.length > 0 ? [ui.title("DNSSEC checks in the last hour"), ...parts] : [];
    } catch {
      return [ui.hint("Could not load the last hour of DNSSEC checks.")];
    }
  }

  return {
    render,
    groups,
    searchSuffixes,
    explain,
    forwardingAdvice,
    diagnosis,
    validation,
    recent,
    blockedChecks,
  };
})();
