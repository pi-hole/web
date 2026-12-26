/* Pi-hole: A black hole for Internet advertisements
 *  (c) 2026 Pi-hole, LLC (https://pi-hole.net)
 *  Network-wide ad blocking via your own hardware.
 *
 *  This file is copyright under the latest version of the EUPL.
 *  Please see LICENSE file for your rights under this license. */

"use strict";

// Shared by DNS Insights and individual queries. No polling and no DNS probes.
globalThis.dnsTraffic = (function () {
  const limit = 1000;
  const number = value => value.toLocaleString();
  const clock = time => new Date(time * 1000).toLocaleTimeString();
  const known = name => Boolean(name && name !== "hidden" && !name.includes("*"));
  const visible = ip => Boolean(ip && ip !== "0.0.0.0" && ip !== "::");
  const remote = q =>
    visible(q.client.ip) && q.client.ip !== "::1" && !q.client.ip.startsWith("127.");
  const completed = q => !["NONE", "UNKNOWN"].includes(q.reply.type);
  const timed = q => completed(q) && q.reply.time > 0;
  const slow = q => timed(q) && q.reply.time > 0.1;
  const failed = q => ["REFUSED", "SERVFAIL"].includes(q.reply.type) || q.dnssec === "BOGUS";
  const keyQuery = q => q.client.ip === "::" && ["DS", "DNSKEY"].includes(q.type);
  const lookup = q =>
    remote(q) &&
    ["A", "AAAA", "HTTPS"].includes(q.type) &&
    ["CACHE", "CACHE_STALE", "FORWARDED"].includes(q.status);
  const keyFor = q => JSON.stringify([q.domain.toLowerCase(), q.type, q.client.ip]);
  const median = values => {
    const sorted = values.toSorted((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  };

  // Use only recorded Extended DNS Errors. Indeterminate and bogus
  // are intentionally less specific than missing signatures or proofs.
  function validationReason(code) {
    const meanings = {
      1: "Unsupported key algorithm.",
      2: "Unsupported DS digest.",
      5: "Validation was inconclusive.",
      6: "Validation failed.",
      7: "A signature expired. Check the clock.",
      8: "A signature is not valid yet. Check the clock.",
      9: "A key was missing.",
      10: "A signature was missing.",
      11: "No usable signing key.",
      12: "A proof of absence was missing.",
      13: "A cached error.",
      22: "No server was reachable.",
      23: "A network error.",
      24: "The reply contained invalid data.",
      25: "The signature dates are invalid.",
      27: "Unsupported NSEC3 settings.",
    };
    return meanings[code] ?? "Another validation error.";
  }

  function relatedFailures(keys) {
    return [
      ...new Set(
        keys
          .filter(q => q.dnssec === "BOGUS")
          .map(q => q.type + " for " + q.domain + (q.upstream ? " via " + q.upstream : ""))
      ),
    ].slice(0, 3);
  }

  async function read(filters) {
    const params = new URLSearchParams({ ...filters, length: limit });
    const result = await $.getJSON(document.body.dataset.apiurl + "/queries?" + params);
    const rows = result.queries.toSorted((a, b) => a.time - b.time);
    return { rows, total: result.recordsFiltered, partial: result.recordsFiltered > rows.length };
  }

  function group(rows, key) {
    const groups = new Map();
    for (const q of rows) {
      const id = key(q);
      if (!groups.has(id)) {
        groups.set(id, []);
      }

      groups.get(id).push(q);
    }

    return Array.from(groups, ([, items]) => items);
  }

  function impact(rows) {
    const lookups = rows.filter(q => lookup(q));
    const replies = lookups.filter(q => timed(q));
    const times = replies.map(q => q.reply.time * 1000).toSorted((a, b) => a - b);
    return {
      count: replies.length,
      slow: replies.filter(q => slow(q)).length,
      failed: lookups.filter(q => failed(q)).length,
      cached: replies.filter(q => q.status !== "FORWARDED").length,
      optimized: replies.filter(q => q.status === "CACHE_STALE").length,
      pending: lookups.filter(q => !completed(q)).length,
      p95: times[Math.ceil(times.length * 0.95) - 1] ?? null,
    };
  }

  function byClient(rows) {
    return group(
      rows.filter(q => lookup(q)),
      q => q.client.ip
    )
      .map(items => ({ ip: items[0].client.ip, ...impact(items) }))
      .filter(item => item.slow || item.failed || item.pending)
      .toSorted((a, b) => b.failed - a.failed || b.pending - a.pending || b.slow - a.slow);
  }

  // A candidate dependency must have the same DNS suffix, label by label,
  // and start near the original lookup. Never count it twice in a burst.
  function dependencies(requests, rows) {
    const keys = rows.filter(q => keyQuery(q));
    const nearby = new Set();
    const followups = new Set();
    let matches = 0;
    for (const q of requests) {
      const name = q.domain.toLowerCase();
      if (!known(name)) {
        continue;
      }

      let found = false;
      for (const check of keys) {
        const delay = check.time - q.time;
        const zone = check.domain.toLowerCase();
        if (
          delay >= 0 &&
          delay <= 10 &&
          known(zone) &&
          (name === zone || name.endsWith("." + zone))
        ) {
          followups.add(check);
          if (delay <= 1) {
            nearby.add(check);
            found = true;
          }
        }
      }

      if (found) {
        matches++;
      }
    }

    return { matches, keys: [...nearby], withinTenSeconds: followups.size };
  }

  function cadence(rows) {
    if (rows.length < 4) {
      return;
    }

    const gaps = rows.slice(1).map((q, i) => q.time - rows[i].time);
    const typical = median(gaps);
    const regular = gaps.filter(gap => Math.abs(gap - typical) <= typical * 0.15);
    if (typical >= 1 && regular.length >= 0.75 * gaps.length) {
      return Math.round(typical);
    }
  }

  // A missing log reply can also be work in progress. Give it time to finish.
  function issue(q, until) {
    if (!completed(q)) {
      return until - q.time >= 30 ? "No recorded reply" : "";
    }

    if (failed(q)) {
      return "Failed lookup";
    }

    if (q.reply.type === "NXDOMAIN") {
      return "Name not found";
    }

    return slow(q) ? "Slow lookup" : "";
  }

  function incidents(rows, until) {
    const candidates = rows.filter(q => remote(q) && known(q.domain) && issue(q, until));
    const groups = group(candidates, q => keyFor(q) + issue(q, until));
    const results = [];
    for (const items of groups) {
      const first = items[0];
      const last = items.at(-1);
      const kind = issue(first, until);
      if (items.length < 3 && !(items.length >= 2 && failed(first))) {
        continue;
      }

      const identity = keyFor(first);
      const recovery = rows.find(
        q =>
          q.time > last.time &&
          keyFor(q) === identity &&
          completed(q) &&
          !failed(q) &&
          q.reply.type !== "NXDOMAIN" &&
          (kind !== "Slow lookup" || (timed(q) && !slow(q)))
      );
      results.push({
        first,
        last,
        kind,
        count: items.length,
        interval: cadence(items),
        recovery,
        related: dependencies(items, rows),
      });
    }

    return results.toSorted((a, b) => b.count - a.count);
  }

  function timeline(rows, from, until) {
    const entries = rows.filter(q => remote(q) && issue(q, until));
    if (entries.length === 0) {
      return [];
    }

    const width = Math.max(1, Math.ceil((until - from) / 12));
    return group(entries, q => Math.floor((q.time - from) / width)).map(items => {
      const start = from + width * Math.floor((items[0].time - from) / width);
      return {
        start,
        end: Math.min(start + width, until),
        count: items.length,
        missing: items.filter(q => !completed(q)).length,
        slow: items.filter(q => slow(q)).length,
        failed: items.filter(q => failed(q)).length,
        negative: items.filter(q => q.reply.type === "NXDOMAIN").length,
      };
    });
  }

  function routeFor(q, rules) {
    const name = q.domain.toLowerCase();
    return rules
      .map(rule => rule.split(","))
      .find(
        ([active, , target, zone]) =>
          active === "true" &&
          zone &&
          (name === zone.toLowerCase() || name.endsWith("." + zone.toLowerCase())) &&
          (target === q.upstream || target + "#53" === q.upstream)
      );
  }

  // Persist only numeric summaries. Counters are process totals. Query Log
  // measurements describe just the requested window.
  function counters(snapshot) {
    const sum = (rows, key) => rows.reduce((n, row) => n + row[key], 0);
    const servers = snapshot.upstreams;
    const pools = snapshot.encryption.filter(p => p.active && ["DoT", "DoH"].includes(p.transport));
    return {
      replies: sum(servers, "replies"),
      ms: sum(servers, "total_ms"),
      slow: sum(servers, "slow"),
      bogus: sum(servers, "bogus"),
      errors: sum(servers, "servfail") + sum(servers, "refused") + sum(servers, "other_error"),
      forwards: snapshot.resolver.forwarded,
      missing: snapshot.resolver.unanswered,
      exchanges: sum(pools, "queries_total"),
      reused: sum(pools, "queries_reused"),
      refreshes: sum(servers, "refresh_replies"),
      slowRefreshes: sum(servers, "refresh_slow"),
    };
  }

  function difference(before, now) {
    if (now.started >= before.until && now.started > before.started) {
      return now.totals;
    }

    if (Math.abs(before.started - now.started) > 2) {
      return;
    }

    const delta = {};
    for (const [key, value] of Object.entries(now.totals)) {
      delta[key] = value - before.totals[key];
      if (!Number.isFinite(delta[key]) || delta[key] < 0) {
        return;
      }
    }

    return delta;
  }

  return {
    limit,
    number,
    clock,
    known,
    visible,
    timed,
    completed,
    slow,
    failed,
    keyQuery,
    validationReason,
    relatedFailures,
    read,
    impact,
    byClient,
    dependencies,
    cadence,
    incidents,
    timeline,
    routeFor,
    counters,
    difference,
  };
})();
