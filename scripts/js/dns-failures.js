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
  const { number } = dnsTraffic;

  function shortName(q) {
    return q.zone
      ? `Try ${q.domain}.${q.zone}. If it works, add ${q.zone} to this device's search domains.`
      : "Check the device's search domain and local records.";
  }

  // The API classifies the evidence. Keep wording and actionable advice here.
  function explain(kind, q, domainNeeded) {
    switch (kind) {
      case "search_suffix":
        return [
          "Search domain added",
          `The device also got an address for ${q.base}, so it probably added its search domain ${q.zone}. Usually harmless.`,
        ];
      case "validation_abandoned":
        return [
          "DNSSEC check stopped",
          "Pi-hole could not finish validation. Check the FTL log at the time shown for a work limit or a failed key lookup. Keep DNSSEC enabled.",
        ];
      case "internal_dnssec":
        return [
          "Internal DNSSEC check failed",
          `Check that the upstream returns complete DNSSEC proofs for ${q.type}.`,
        ];
      case "dnssec":
        return [
          "DNSSEC validation failed",
          "Check the server's errors first, then the system clock.",
        ];
      case "no_upstream":
        return ["No general upstream configured", "Add an upstream in the DNS settings."];
      case "ptr_error":
        return ["Reverse lookup failed", "Check the server for this address range."];
      case "conditional_missing":
        return [
          "Local resolver reported no such name",
          `${q.target}, the server for ${q.zone}, does not know this name. Check its local records.`,
        ];
      case "conditional_servfail":
        return [
          "Local resolver could not answer",
          `${q.target}, the server for ${q.zone}, could not answer. Check that this name still exists there.`,
        ];
      case "conditional_error":
        return [
          "Conditional resolver returned an error",
          `${q.target}, the server for ${q.zone}, returned an error. Check its logs.`,
        ];
      case "multicast":
        return ["Multicast name", "Names ending in .local usually use multicast DNS."];
      case "short_external":
        return ["Short name sent outside the network", shortName(q)];
      case "short_name":
        return [
          "Single-label hostname",
          domainNeeded ? "Pi-hole keeps short names local. " + shortName(q) : shortName(q),
        ];
      case "route_mismatch":
        return [
          "Check the forwarding destination",
          `The rule for ${q.zone} points to ${q.target}.`,
        ];
      case "local_external":
        return [
          "Possible missing local route",
          "An outside server got this local name. Check local records or add a forwarding rule.",
        ];
      case "nxdomain":
        return ["Name not found", "Check the spelling."];
      default:
        return ["Resolver error", "Check the upstream server."];
    }
  }

  function examples(items, range, link, { element, hint }) {
    const entries = [];
    for (const { q, advice } of items) {
      const time =
        Date.now() / 1000 - q.time < 86_400
          ? dnsTraffic.clock(q.time)
          : new Date(q.time * 1000).toLocaleString();
      const source =
        q.upstream ??
        (["CACHE", "CACHE_STALE"].includes(q.status) ? "Cache" : "No upstream recorded");
      const row = element("section", undefined, "dns-note");
      const outcome =
        q.reply.type === "NONE" && q.dnssec === "BOGUS"
          ? "Validation failed"
          : q.reply.type === "NONE" && q.dnssec === "ABANDONED"
            ? "Validation stopped"
            : q.reply.type;
      row.append(
        element("strong", q.domain + " · " + q.type + " · " + outcome),
        hint(`${time} · ${dnsTraffic.keyQuery(q) ? "Internal" : q.client.ip} · ${source}`),
        element("p", advice, "mb-1"),
        link("View this name", { ...range, domain: q.domain, client_ip: q.client.ip })
      );
      entries.push(row);
    }

    return entries;
  }

  function render(ui, range, data, { link }) {
    const { title, hint, sectionWithTitle } = ui;
    const heading = title("Recent DNS failures");
    const { groups: results, misses, domain_needed: domainNeeded } = data.clients.findings;
    const parts = [heading];
    if (results.length > 0) {
      parts.push(hint("Grouped by likely cause."));
    }

    const evidence = data.clients?.validation;
    if (evidence && (evidence.servfail || evidence.refused || evidence.nxdomain)) {
      parts.push(
        hint(
          `All replies · ${number(evidence.servfail)} SERVFAIL · ${number(evidence.refused)} REFUSED · ${number(evidence.nxdomain)} NXDOMAIN, including routine ones.`
        )
      );
    }

    if (results.length === 0 && misses.length === 0) {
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

    for (const { kind, count, examples: rows } of results) {
      const [reason] = explain(kind, rows[0], domainNeeded);
      const items = rows
        .toSorted((a, b) => b.time - a.time)
        .map(q => ({ q, advice: explain(kind, q, domainNeeded)[1] }));
      const entries = examples(items, range, link, ui);
      parts.push(sectionWithTitle(reason + " · " + number(count), ...entries));
    }

    return parts;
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

  const firstExample = (v, source) =>
    v.parents?.find(g => g.upstream === source.upstream)?.domain ?? source.example;

  function checkCount(failed, total) {
    const kind = failed.every(r => !r.dnskey_failed)
      ? "DS"
      : failed.every(r => !r.ds_failed)
        ? "DNSKEY"
        : "DS or DNSKEY";
    return countText(total, "failed " + kind + " check");
  }

  // The upstream on the original lookup can differ from the one providing
  // the DS or DNSKEY. Never attribute a validation failure using the former.
  function diagnosis(v, groups = []) {
    const rows = v.sources.toSorted((a, b) => failedChecks(b) - failedChecks(a));
    const failed = rows.filter(r => failedChecks(r));
    const total = dnsInsights.sum(rows, "ds_failed") + dnsInsights.sum(rows, "dnskey_failed");
    const [first] = failed;
    const missing = dnsInsights.sum(rows, "missing");
    const errors = dnsInsights.sum(rows, "errors");
    const result = { rows, total, missing, errors, level: "info", insecure: 0 };
    if (!total) {
      const local = groups.find(g => g.kind === "conditional_servfail");
      if (local && local.count === v.failed) {
        result.heading = "The local resolver returned SERVFAIL";
        result.text =
          "These failures came from a conditional forwarding server. See Recent DNS failures.";
        return result;
      }

      return noFailedChecks(result, v.failed);
    }

    const names = countText(v.names, "name");
    const what = checkCount(failed, total);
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
      const example = firstExample(v, first);
      result.heading = "DNSSEC checks failed via " + sourceName(first);
      result.text =
        `${what} across ${names} through this resolver. ` +
        (example ? `Start with ${example}. ` : "") +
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

  function parentChecks(ui, data) {
    const { parents } = data.validation;
    if (!parents?.length) {
      return [];
    }

    const { hint } = ui;

    const pairs = parents.map(group => {
      const link = ui.element("a", group.domain);
      const filters = {
        from: data.from,
        until: data.until,
        type: "DS",
        domain: group.domain,
        dnssec: "BOGUS",
      };
      if (group.upstream && !group.upstream.includes("://")) {
        filters.upstream = group.upstream;
      }

      link.href = document.body.dataset.webhome + "queries?" + new URLSearchParams(filters);
      return [sourceName(group), link, group.checks, group.lookups];
    });
    return [
      ui.table(["Validation resolver", "DS name", "Failed DS checks", "Related lookups"], pairs),
      hint("Select a name to open its Query Log. One check can affect several lookups."),
    ];
  }

  function validation(ui, data, automatic = false) {
    const v = data?.validation;
    if (!v) {
      return [];
    }

    const { hint, insight, sectionWithTitle } = ui;
    const result = diagnosis(v, data.findings?.groups);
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
    details.push(...parentChecks(ui, data));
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
      if (automatic && b.count < 3) {
        continue;
      }

      const recurring = b.count >= 3 && !data.partial;
      const policy = b.status.startsWith("GRAVITY") ? "Gravity blocked" : "A local rule blocked";
      const client = b.client ? " for " + b.client : "";
      const text =
        `${policy} ${b.example}${client} at ${dnsTraffic.clock(b.last)}. A validating client needs these replies.` +
        (b.status.startsWith("GRAVITY") ? "" : " Check the deny rule.");
      const box = automatic
        ? ui.table(
            [
              "Record type",
              data.partial ? "Blocked in available history" : "Blocked in the last hour",
              "Last block",
            ],
            [
              [
                b.type,
                ui.check(b.count, recurring ? "warning" : "info", text),
                dnsTraffic.clock(b.last),
              ],
            ]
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
    explain,
    diagnosis,
    validation,
    recent,
    blockedChecks,
  };
})();
