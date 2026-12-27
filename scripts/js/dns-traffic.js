/* Pi-hole: A black hole for Internet advertisements
 *  (c) 2026 Pi-hole, LLC (https://pi-hole.net)
 *  Network-wide ad blocking via your own hardware.
 *
 *  This file is copyright under the latest version of the EUPL.
 *  Please see LICENSE file for your rights under this license. */

"use strict";

// Shared by DNS Insights and individual queries. No polling and no DNS probes.
globalThis.dnsTraffic = (function () {
  const number = value => value.toLocaleString();
  const clock = time => new Date(time * 1000).toLocaleTimeString();
  const span = seconds =>
    seconds >= 120 ? number(Math.round(seconds / 60)) + " minutes" : number(seconds) + " seconds";
  const known = name => Boolean(name && name !== "hidden" && !name.includes("*"));
  const visible = ip => Boolean(ip && ip !== "0.0.0.0" && ip !== "::");
  const remote = q =>
    visible(q.client.ip) && q.client.ip !== "::1" && !q.client.ip.startsWith("127.");
  // A truncated UDP reply is followed by the same request over TCP.
  const rejected = q => ["BOGUS", "ABANDONED"].includes(q.dnssec);
  const completed = q =>
    rejected(q) || q.dnssec === "TRUNCATED" || !["NONE", "UNKNOWN"].includes(q.reply.type);
  const unanswered = q => !completed(q);
  // Validating resolvers, browsers and reverse lookups ask for names that
  // may not exist. A missing name is the expected answer there.
  const routine = q =>
    q.reply.type === "NXDOMAIN" &&
    (["DS", "DNSKEY", "PTR"].includes(q.type) || /^_\d+\._[a-z]+\./u.test(q.domain));
  const timed = q => q.dnssec !== "TRUNCATED" && completed(q) && q.reply.time > 0;
  const slow = q => timed(q) && q.reply.time > 0.1;
  const failed = q => ["REFUSED", "SERVFAIL"].includes(q.reply.type) || rejected(q);
  const keyQuery = q => q.client.ip === "::" && ["DS", "DNSKEY"].includes(q.type);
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
      6: "Validation failed. A server error can cause this too.",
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
    number,
    clock,
    span,
    known,
    visible,
    remote,
    timed,
    completed,
    unanswered,
    routine,
    slow,
    failed,
    keyQuery,
    validationReason,
    relatedFailures,
    dependencies,
    cadence,
    counters,
    difference,
  };
})();
