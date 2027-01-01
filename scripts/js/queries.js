/* Pi-hole: A black hole for Internet advertisements
 *  (c) 2017 Pi-hole, LLC (https://pi-hole.net)
 *  Network-wide ad blocking via your own hardware.
 *
 *  This file is copyright under the latest version of the EUPL.
 *  Please see LICENSE file for your rights under this license.  */

/* global apiFailure:false, clientTimerButton:false, explainDnsQuery:false, moment:false, utils:false, REFRESH_INTERVAL:false */

"use strict";

// These values are provided by the API
// We initialize them as null and populate them during page init.
let beginningOfTime = null; // seconds since epoch
// endOfTime should be the end of today (local), in seconds since epoch
const endOfTime = moment().endOf("day").unix();
// Keep the picker's display defaults out of the API filters. Even a range
// covering the entire history makes FTL count every matching query.
let from = null;
let until = null;

const dateformat = "MMM Do YYYY, HH:mm";
const defaultViewKey = "query-log-default-view";

let table = null;
let cursor = null;
let latestRequest;
const queryError = $('<div class="alert alert-danger" role="alert"></div>');
const filters = [
  "client_ip",
  "client_name",
  "domain",
  "upstream",
  "type",
  "status",
  "reply",
  "dnssec",
];
let doDNSSEC = false;

// Check if pihole is validiting DNSSEC
function getDnssecConfig() {
  $.getJSON(document.body.dataset.apiurl + "/config/dns/dnssec", data => {
    doDNSSEC = data.config.dns.dnssec;

    // Redraw the table to show the icons. If the first request is still pending,
    // its rows are drawn with them anyway.
    if (doDNSSEC && table.rows().any()) {
      table.draw(false);
    }
  });
}

function initDateRangePicker(data) {
  // earliest_timestamp is provided in seconds since epoch
  // We have two sources: earliest_timestamp_disk (on-disk) and earliest_timestamp (in-memory)
  // Use whichever is smallest and non-zero
  const diskTimestamp = Number(data.earliest_timestamp_disk);
  const memoryTimestamp = Number(data.earliest_timestamp);

  // Filter out zero/invalid timestamps
  const validTimestamps = [diskTimestamp, memoryTimestamp].filter(ts => ts > 0);

  // Use the smallest valid timestamp, or null if none exist
  beginningOfTime = validTimestamps.length > 0 ? Math.min(...validTimestamps) : null;

  // Round down to nearest 5-minute segment (300 seconds) if valid
  if (beginningOfTime !== null) {
    beginningOfTime = Math.floor(beginningOfTime / 300) * 300;
  }

  // If there's no valid data in the database, disable the datepicker
  if (beginningOfTime === null) {
    $("#querytime").prop("disabled", true);
    $("#querytime").addClass("disabled");
    $("#querytime-note").text("ℹ️ No data in the database");
    return;
  }

  const minDateMoment = moment.unix(beginningOfTime);
  let maxDateMoment = moment.unix(endOfTime);
  const buildRanges = () => ({
    "Last 10 Minutes": [moment().subtract(10, "minutes"), moment()],
    "Last Hour": [moment().subtract(1, "hours"), moment()],
    Today: [moment().startOf("day"), maxDateMoment],
    Yesterday: [
      moment().subtract(1, "days").startOf("day"),
      moment().subtract(1, "days").endOf("day"),
    ],
    "Last 7 Days": [moment().subtract(6, "days").startOf("day"), maxDateMoment],
    "Last 30 Days": [moment().subtract(29, "days").startOf("day"), maxDateMoment],
    "This Month": [moment().startOf("month"), maxDateMoment],
    "Last Month": [
      moment().subtract(1, "month").startOf("month"),
      moment().subtract(1, "month").endOf("month"),
    ],
    "This Year": [moment().startOf("year"), maxDateMoment],
    "All Time": [minDateMoment, maxDateMoment],
  });

  const querytime = $("#querytime");
  querytime.prop("disabled", false).removeClass("disabled");
  $("#querytime-note").empty();
  querytime.daterangepicker(
    {
      timePicker: true,
      timePickerIncrement: 1,
      timePicker24Hour: true,
      locale: { format: dateformat },
      startDate: from === null ? minDateMoment : moment.unix(from),
      endDate: until === null ? maxDateMoment : moment.unix(until),
      ranges: buildRanges(),
      // Don't allow selecting dates outside the database range
      minDate: minDateMoment,
      maxDate: maxDateMoment,
      opens: "center",
      showDropdowns: true,
      autoUpdateInput: true,
    },
    (start, end, label) => {
      from = label === "All Time" ? null : start.valueOf() / 1000;
      until = label === "All Time" ? null : end.clone().endOf("minute").valueOf() / 1000;
    }
  );

  querytime.on("show.daterangepicker", (_, picker) => {
    // Refresh relative ranges so options like "Last 10 Minutes" are based on now.
    // A tab can stay open past midnight. Advance the calendar limit as well.
    maxDateMoment = moment().endOf("day");
    picker.maxDate = maxDateMoment.clone();
    picker.ranges = buildRanges();
    picker.updateView();
    picker.updateCalendars();
  });
}

function handleAjaxError(xhr, textStatus) {
  // Ignore the failure of a request that was already replaced by a newer one
  if (xhr !== latestRequest) {
    return;
  }

  // Reload the page if the session expired
  apiFailure(xhr);

  // The next request starts from the newest query again
  cursor = null;

  let hint = "Click Refresh to try again.";
  if (xhr.status >= 400 && xhr.status < 500) {
    // Repeating a rejected request does not help
    liveMode = false;
    $("#live").prop("checked", false);
    hint = "Check the filters and click Refresh.";
  } else if (liveMode) {
    utils.setTimer(liveUpdate, 5 * REFRESH_INTERVAL.query_log);
    hint = "Trying again in a moment.";
  }

  let message = "Could not update the list.";
  if (textStatus === "timeout") {
    message = "The server took too long to respond.";
  } else if (!table.rows().any()) {
    message = "Could not load the queries.";
  }

  // Do not draw the table here, this would repeat the failed request
  $("#all-queries .dt-empty").text("No data loaded");
  queryError.text(`${message} ${hint}`).prependTo("#recent-queries > .card-body");
}

function parseQueryStatus(data) {
  const buttonAllow =
    '<button type="button" class="btn btn-sm text-nowrap btn-whitelist"><i class="fas fa-check"></i> Allow</button>';
  const buttonDeny =
    '<button type="button" class="btn btn-sm text-nowrap btn-blacklist"><i class="fa fa-ban"></i> Deny</button>';

  // Parse query status
  let fieldtext;
  let buttontext;
  let icon = null;
  let colorClass = false;
  let blocked = false;
  let isCNAME = false;
  switch (data.status) {
    case "GRAVITY":
      colorClass = "text-red";
      icon = "fa-solid fa-ban";
      fieldtext = "Blocked (gravity)";
      buttontext = buttonAllow;
      blocked = true;
      break;
    case "FORWARDED":
      colorClass = "text-green";
      icon = "fa-solid fa-cloud-download-alt";
      fieldtext =
        (data.reply.type !== "UNKNOWN" ? "Forwarded, reply from " : "Forwarded to ") +
        utils.escapeHtml(data.upstream);
      buttontext = buttonDeny;
      break;
    case "CACHE":
      colorClass = "text-green";
      icon = "fa-solid fa-database";
      fieldtext = "Served from cache";
      buttontext = buttonDeny;
      break;
    case "REGEX":
      colorClass = "text-red";
      icon = "fa-solid fa-ban";
      fieldtext = "Blocked (regex)";
      buttontext = buttonAllow;
      blocked = true;
      break;
    case "DENYLIST":
      colorClass = "text-red";
      icon = "fa-solid fa-ban";
      fieldtext = "Blocked (exact)";
      buttontext = buttonAllow;
      blocked = true;
      break;
    case "EXTERNAL_BLOCKED_IP":
      colorClass = "text-red";
      icon = "fa-solid fa-ban";
      fieldtext = "Blocked (external, IP)";
      buttontext = "";
      blocked = true;
      break;
    case "EXTERNAL_BLOCKED_NULL":
      colorClass = "text-red";
      icon = "fa-solid fa-ban";
      fieldtext = "Blocked (external, NULL)";
      buttontext = "";
      blocked = true;
      break;
    case "EXTERNAL_BLOCKED_NXRA":
      colorClass = "text-red";
      icon = "fa-solid fa-ban";
      fieldtext = "Blocked (external, NXRA)";
      buttontext = "";
      blocked = true;
      break;
    case "EXTERNAL_BLOCKED_EDE15":
      colorClass = "text-red";
      icon = "fa-solid fa-ban";
      fieldtext = "Blocked (external, EDE15)";
      buttontext = "";
      blocked = true;
      break;
    case "GRAVITY_CNAME":
      colorClass = "text-red";
      icon = "fa-solid fa-ban";
      fieldtext = "Blocked (gravity, CNAME)";
      buttontext = buttonAllow;
      isCNAME = true;
      blocked = true;
      break;
    case "REGEX_CNAME":
      colorClass = "text-red";
      icon = "fa-solid fa-ban";
      fieldtext = "Blocked (regex denied, CNAME)";
      buttontext = buttonAllow;
      isCNAME = true;
      blocked = true;
      break;
    case "DENYLIST_CNAME":
      colorClass = "text-red";
      icon = "fa-solid fa-ban";
      fieldtext = "Blocked (exact denied, CNAME)";
      buttontext = buttonAllow;
      isCNAME = true;
      blocked = true;
      break;
    case "DBBUSY":
      colorClass = "text-red";
      icon = "fa-solid fa-ban";
      fieldtext = "Blocked (database busy)";
      buttontext = "";
      blocked = true;
      break;
    case "RETRIED":
      colorClass = "text-green";
      icon = "fa-solid fa-redo"; // fa-repeat
      fieldtext = "Retried";
      buttontext = "";
      break;
    case "RETRIED_DNSSEC":
      colorClass = "text-green";
      icon = "fa-solid fa-redo"; // fa-repeat
      fieldtext = "Retried (ignored)";
      buttontext = "";
      break;
    case "IN_PROGRESS":
      colorClass = "text-green";
      icon = "fa-solid fa-hourglass-half";
      fieldtext = "Already forwarded, awaiting reply";
      buttontext = buttonDeny;
      break;
    case "CACHE_STALE":
      colorClass = "text-green";
      icon = "fa-solid fa-infinity";
      fieldtext = "Served by cache optimizer";
      buttontext = buttonDeny;
      break;
    case "SPECIAL_DOMAIN":
      colorClass = "text-red";
      icon = "fa-solid fa-ban";
      fieldtext = utils.escapeHtml(data.status);
      buttontext = "";
      blocked = true;
      break;
    default:
      colorClass = "text-orange";
      icon = "fa-solid fa-question";
      fieldtext = utils.escapeHtml(data.status);
      buttontext = "";
  }

  const matchText =
    colorClass === "text-green" ? "allowed" : colorClass === "text-red" ? "blocked" : "matched";

  return {
    fieldtext,
    buttontext,
    colorClass,
    icon,
    isCNAME,
    matchText,
    blocked,
  };
}

function formatReplyTime(replyTime, type) {
  if (type === "display") {
    // Units:
    //  - seconds if replytime >= 1 second
    //  - milliseconds if reply time >= 100 µs
    //  - microseconds otherwise
    return replyTime < 1e-4
      ? (1e6 * replyTime).toFixed(1) + " µs"
      : replyTime < 1
        ? (1e3 * replyTime).toFixed(1) + " ms"
        : replyTime.toFixed(1) + " s";
  }

  // else: return the number itself (for sorting and searching)
  return replyTime;
}

// Parse DNSSEC status
function parseDNSSEC(data) {
  let icon = ""; // Icon to display
  let color = ""; // Class to apply to text
  let text = data.dnssec; // Text to display
  switch (text) {
    case "SECURE":
      icon = "fa-solid fa-lock";
      color = "text-green";
      break;
    case "INSECURE":
      icon = "fa-solid fa-lock-open";
      color = "text-orange";
      break;
    case "BOGUS":
      icon = "fa-solid fa-exclamation-triangle";
      color = "text-red";
      break;
    case "ABANDONED":
      icon = "fa-solid fa-exclamation-triangle";
      color = "text-red";
      break;
    default:
      // No DNSSEC or UNKNOWN
      text = "N/A";
      color = "";
      icon = "";
  }

  return { text, icon, color };
}

function formatInfo(data) {
  // Parse Query Status
  const dnssec = parseDNSSEC(data);
  const queryStatus = parseQueryStatus(data);

  // Helper to format detail blocks
  const addDetail = (title, value) => {
    let item = "<div>";
    if (title !== "") {
      item += `<span class="text-secondary me-2">${title}:</span>`;
    }

    return item + `${value}</div>`;
  };

  // Always show query type
  const queryTypeInfo = addDetail("Query type", utils.escapeHtml(data.type));

  let statusInfo = "";
  if (queryStatus.colorClass !== false) {
    statusInfo = addDetail(
      "Status",
      `<strong class="status-info ${queryStatus.colorClass}">${queryStatus.fieldtext}</strong>`
    );
  }

  let listInfo = "";
  if (data.list_id !== null && data.list_id !== -1) {
    // Some list matched - add link to search page
    const searchLink =
      data.domain !== "hidden"
        ? `, <a href="search?domain=${encodeURIComponent(queryStatus.isCNAME ? data.cname : data.domain)}" target="_blank">search lists</a>`
        : "";
    listInfo = addDetail("", `Query was ${queryStatus.matchText}${searchLink}`);
  }

  let cnameInfo = "";
  if (queryStatus.isCNAME) {
    cnameInfo = addDetail(
      "",
      `Query was blocked during CNAME inspection of ${utils.escapeHtml(data.cname)}`
    );
  }

  // Show TTL if applicable
  let ttlInfo = "";
  if (data.ttl > 0) {
    ttlInfo = addDetail(
      "Time-to-live (TTL)",
      moment.duration(data.ttl, "s").humanize() + ` (${data.ttl}s)`
    );
  }

  // Show client information, show hostname only if available
  const ipInfo =
    data.client.name !== null && data.client.name.length > 0
      ? utils.escapeHtml(data.client.name) + " (" + utils.escapeHtml(data.client.ip) + ")"
      : utils.escapeHtml(data.client.ip);
  const clientInfo = addDetail("Client", '<strong class="client-info">' + ipInfo + "</strong>");

  // Show DNSSEC status if applicable
  let dnssecInfo = "";
  if (dnssec.color !== "") {
    dnssecInfo = addDetail(
      "DNSSEC status",
      `<strong class="${dnssec.color}">${dnssec.text}</strong>`
    );
  }

  // Show long-term database information if applicable
  let dbInfo = "";
  if (data.dbid !== false) {
    dbInfo = addDetail("Database ID", data.id);
  }

  // Always show reply info. Add reply time if applicable
  let replyInfo = "";
  const replyTime = " (" + formatReplyTime(data.reply.time, "display") + ")";
  replyInfo =
    data.reply.type !== "UNKNOWN"
      ? addDetail("Reply", utils.escapeHtml(data.reply.type) + replyTime)
      : addDetail("Reply", "No reply received");

  // Show extended DNS error if applicable
  let edeInfo = "";
  if (data.ede !== null && data.ede.text !== null) {
    let edeClass = "";
    if (dnssec.color !== "") {
      edeClass = ' class="' + dnssec.color + '"';
    }

    edeInfo += addDetail(
      "Extended DNS error",
      `<strong${edeClass}>${utils.escapeHtml(data.ede.text)}</strong>`
    );
  }

  // Compile extra info for displaying
  const info = $(
    '<div class="d-sm-flex flex-wrap column-gap-4 row-gap-1">' +
      addDetail("Received on", moment.unix(data.time).format("Y-MM-DD HH:mm:ss.SSS z")) +
      queryTypeInfo +
      clientInfo +
      dnssecInfo +
      edeInfo +
      statusInfo +
      cnameInfo +
      listInfo +
      ttlInfo +
      replyInfo +
      dbInfo +
      '<div class="w-100 mt-2"><button type="button" class="btn btn-sm btn-outline-primary explain-query">Explain this query</button></div>' +
      "</div>"
  );

  // Hidden clients cannot be targeted
  if (data.client.ip !== "0.0.0.0" && data.client.ip !== "::") {
    const button = clientTimerButton(data.client.ip, data.client.name);
    button.append(" Blocking timer");
    info.find(".client-info").after(button);

    // Only offered where the query can be allowed permanently, too
    if (queryStatus.blocked && queryStatus.buttontext && data.domain !== "hidden") {
      const allow = clientTimerButton(data.client.ip, data.client.name, data.domain);
      allow.append(" Allow for this client");
      info.find(".status-info").after(allow);
    }
  }

  return info;
}

function setSelectSuggestions(name, value, suggestions) {
  const obj = $("#" + name + "_filter");
  obj.empty();

  // In order for the placeholder value to appear, we have to have a blank
  // <option> as the first option in our <select> control. This is because
  // the browser tries to select the first option by default. If our first
  // option were non-empty, the browser would display this instead of the
  // placeholder.
  obj.append($("<option />"));

  // Preserve the selected value even when it isn't in the API suggestions.
  if (value && !suggestions.includes(value)) {
    obj.append($("<option />").val(value).text(value));
  }

  for (const text of suggestions) {
    obj.append($("<option />").val(text).text(text));
  }

  obj.val(value ?? "").trigger("change.select2");
}

function getSuggestions() {
  $.get(
    document.body.dataset.apiurl + "/queries/suggestions",
    data => {
      const activeFilters = parseFilters();
      for (const filter of filters) {
        setSelectSuggestions(filter, activeFilters[filter], data.suggestions[filter]);
      }
    },
    "json"
  );
}

function parseFilters() {
  return Object.fromEntries(filters.map(filter => [filter, $(`#${filter}_filter`).val()]));
}

function updateViewButtons(upstream) {
  $("[data-query-view]").each(function () {
    const selected = this.dataset.queryView === (upstream ?? "");
    $(this).toggleClass("active", selected).attr("aria-pressed", String(selected));
  });
}

function applyQueryView(upstream) {
  const filter = $("#upstream_filter");
  if (upstream && [...filter[0].options].every(option => option.value !== upstream)) {
    filter.append($("<option />").val(upstream).text(upstream));
  }

  filter.val(upstream).trigger("change.select2");
  refreshTable();
}

function getAPIURL(queryFilters) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(queryFilters)) {
    if (value !== null && value !== "") {
      params.set(key, value);
    }
  }

  if ($("#disk").prop("checked")) {
    params.set("disk", "true");
  }

  // A bookmark with the same filters in a different order should keep its page.
  params.sort();
  return document.body.dataset.apiurl + "/queries?" + params.toString();
}

let liveMode = false;
const expandedRows = new Set();
$("#live").prop("checked", liveMode);
$("#live").on("click", function () {
  liveMode = $(this).prop("checked");
  if (liveMode) {
    // Live updates have no upper time limit, show this in the date picker, too
    until = null;
    const picker = $("#querytime").data("daterangepicker");
    if (picker) {
      picker.maxDate = moment().endOf("day");
      picker.setEndDate(picker.maxDate);
    }

    liveUpdate();
  }
});

function liveUpdate() {
  if (liveMode) {
    // Keep the user on the page they are viewing
    refreshTable(false);
  }
}

$(() => {
  // Do we want to show DNSSEC icons?
  getDnssecConfig();

  const initialFilters = utils.parseQueryString();
  const savedView = localStorage.getItem(defaultViewKey);
  const defaultView = savedView === "blocklist" || savedView === "permitted" ? savedView : "";
  $("#default-query-view").val(defaultView);
  // Dashboard and bookmarked links specify their own filters.
  if (Object.keys(initialFilters).length === 0 && defaultView) {
    initialFilters.upstream = defaultView;
  }

  for (const [sel, element] of Object.entries(filters)) {
    setSelectSuggestions(element, initialFilters[element], []);
    $(`#${element}_filter`).select2({
      theme: "bootstrap-5",
      width: "100%",
      tags: sel < 4, // Only the first four (client(IP/name), domain, upstream) are allowed to freely specify input
      placeholder: "Select...",
      allowClear: true,
    });
  }

  getSuggestions();
  updateViewButtons(initialFilters.upstream);
  const apiURL = getAPIURL(initialFilters);

  if ("from" in initialFilters) {
    from = Number(initialFilters.from);
  }

  if ("until" in initialFilters) {
    until = Number(initialFilters.until);
  }

  table = $("#all-queries").DataTable({
    ajax: {
      url: apiURL,
      beforeSend(xhr) {
        latestRequest = xhr;
      },
      error: handleAjaxError,
      dataSrc: "queries",
      data(d) {
        if (cursor !== null) {
          d.cursor = cursor;
        }
      },
      dataFilter(d) {
        const json = JSON.parse(d);
        cursor = json.cursor; // Extract cursor from original data

        // Initialize the date picker (if not already done)
        if (beginningOfTime === null) {
          initDateRangePicker(json);
        }

        if (liveMode) {
          utils.setTimer(liveUpdate, REFRESH_INTERVAL.query_log);
        }

        return d;
      },
    },
    responsive: {
      details: false,
    },
    serverSide: true,
    dom:
      "<'row'<'col-sm-4'l><'col-sm-8'p>>" +
      "<'row'<'col-sm-12'tr>>" +
      "<'row'<'col-sm-5'i><'col-sm-7'p>>",
    processing: false,
    order: [[0, "desc"]],
    columns: [
      {
        data: "time",
        responsivePriority: 1,
        className: "dt-left",
        render(data, type) {
          if (type === "display") {
            return moment.unix(data).format("Y-MM-DD [<br class='d-xl-none'>]HH:mm:ss z");
          }

          return data;
        },
        searchable: false,
      },
      { data: "status", responsivePriority: 1, searchable: false },
      { data: "type", responsivePriority: 10, searchable: false },
      { data: "domain", className: "all", render: $.fn.dataTable.render.text() },
      { data: "client.ip", responsivePriority: 1, type: "ip-address" },
      { data: "reply.time", render: formatReplyTime, searchable: false },
      { data: null, className: "all dt-center", sortable: false, searchable: false },
    ],
    lengthMenu: [
      [10, 25, 50, 100, 500, 1000],
      [10, 25, 50, 100, 500, 1000],
    ],
    stateSave: true,
    stateDuration: 0,
    stateSaveCallback(settings, data) {
      utils.stateSaveCallback("query_log_table", data);
    },
    stateLoadCallback() {
      const state = utils.stateLoadCallback("query_log_table");
      // Default to 25 entries if "All" was previously selected
      if (state) {
        const pageLength = state.length;
        state.length = pageLength === -1 ? 25 : pageLength;
      }

      return state;
    },
    rowCallback(row, data) {
      const querystatus = parseQueryStatus(data);

      if (querystatus.icon !== false) {
        $("td:eq(1)", row).html(
          "<i class='fa fa-fw " +
            querystatus.icon +
            " " +
            querystatus.colorClass +
            "' title='" +
            querystatus.fieldtext +
            "'></i>"
        );
      } else if (querystatus.colorClass !== false) {
        $(row).addClass(querystatus.colorClass);
      }

      // Define row background color
      $(row).addClass(querystatus.blocked === true ? "blocked-row" : "allowed-row");

      // Substitute domain by "." if empty
      let domain = data.domain === 0 ? "." : data.domain;

      // Prefix colored DNSSEC icon to domain text
      let dnssecIcon = "";
      if (doDNSSEC === true) {
        const dnssec = parseDNSSEC(data);
        dnssecIcon =
          '<i class="mr-2 fa fa-fw ' +
          dnssec.icon +
          " " +
          dnssec.color +
          '" title="DNSSEC: ' +
          dnssec.text +
          '"></i>';
      }

      // Escape HTML in domain
      domain = dnssecIcon + utils.escapeHtml(domain);

      if (querystatus.isCNAME) {
        // Add domain in CNAME chain causing the query to have been blocked
        data.cname = utils.escapeHtml(data.cname);
        $("td:eq(3)", row).html(domain + "\n(blocked " + data.cname + ")");
      } else {
        $("td:eq(3)", row).html(domain);
      }

      // Show hostname instead of IP if available
      if (data.client.name !== null && data.client.name !== "") {
        $("td:eq(4)", row).text(data.client.name);
      } else {
        $("td:eq(4)", row).text(data.client.ip);
      }

      // Show X-icon instead of reply time if no reply was received
      if (data.reply.type === "UNKNOWN") {
        $("td:eq(5)", row).html('<i class="fa fa-times"></i>');
      }

      if (querystatus.buttontext !== false) {
        // The real name of a hidden domain is unknown, so it cannot be added to a list
        $("td:eq(6)", row).html(data.domain === "hidden" ? "" : querystatus.buttontext);
      }
    },
    drawCallback() {
      queryError.detach();

      // Re-open details rows that were expanded before the table was redrawn
      if (expandedRows.size === 0) {
        return;
      }

      //eslint-disable-next-line no-void
      void this.api()
        .rows()
        .every(function () {
          const data = this.data();
          if (expandedRows.has(data.id)) {
            this.child(formatInfo(data), "details-row").show();
            $(this.node()).addClass("shown");
          }

          return null;
        });
    },
    initComplete() {
      //eslint-disable-next-line no-void
      void this.api()
        .columns()
        .every(function () {
          // Skip columns that are not searchable
          const colIdx = this.index();
          const bSearchable = this.context[0].aoColumns[colIdx].bSearchable;
          if (!bSearchable) {
            return null;
          }

          // Replace footer text with input field for searchable columns
          const input = document.createElement("input");
          input.classList.add("form-control", "form-control-sm");
          input.placeholder = this.footer().textContent;
          this.footer().replaceChildren(input);

          // Event listener for user input
          input.addEventListener("input", () => {
            if (this.search() !== input.value) {
              this.search(input.value).draw();
            }
          });

          return null;
        });
    },
  });

  // Add event listener for adding domains to the allow-/blocklist
  $("#all-queries tbody").on("click", "button", function (event) {
    const button = $(this);
    if (button.hasClass("explain-query")) {
      event.stopPropagation();
      const query = table.row(button.closest("tr").prev()).data();
      if (query) {
        explainDnsQuery(query, parseQueryStatus(query).blocked, $("#disk").prop("checked"));
      }

      return;
    }

    const tr = button.parents("tr");
    const allowButton = button[0].classList.contains("btn-whitelist");
    const denyButton = button[0].classList.contains("btn-blacklist");
    const data = table.row(tr).data();
    if (denyButton) {
      utils.addFromQueryLog(data.domain, "deny");
    } else if (allowButton) {
      utils.addFromQueryLog(data.domain, "allow");
    }

    // Prevent tr click even tto be triggered for row from opening/closing
    event.stopPropagation();
  });

  // Add event listener for opening and closing details, except on rows with "details-row" class
  $("#all-queries tbody").on("click", "tr:not(.details-row)", function () {
    if (getSelection().toString().length > 0) {
      // This event was triggered by a selection, so don't open the row
      return;
    }

    const tr = $(this);
    const row = table.row(tr);

    const queryId = row.data().id;

    if (row.child.isShown()) {
      // This row is already open - close it
      row.child.hide();
      tr.removeClass("shown");
      expandedRows.delete(queryId);
    } else {
      // Open this row. Add a class to the row
      row.child(formatInfo(row.data()), "details-row").show();
      tr.addClass("shown");
      expandedRows.add(queryId);
    }
  });

  // Applying (new) filters starts again from the first page
  $("#refresh").on("click", () => refreshTable());
  $("[data-query-view]").on("click", event => {
    applyQueryView(event.currentTarget.dataset.queryView);
  });
  $("#default-query-view").on("change", event => {
    localStorage.setItem(defaultViewKey, event.currentTarget.value);
  });

  // Disable live mode when #disk is checked
  $("#disk").on("click", function () {
    if ($(this).prop("checked")) {
      $("#live").prop("checked", false);
      $("#live").prop("disabled", true);
      liveMode = false;
    } else {
      $("#live").prop("disabled", false);
    }
  });
});

function refreshTable(resetPage = true) {
  // Set cursor to NULL so we pick up newer queries
  cursor = null;

  // Source data from API
  const activeFilters = parseFilters();
  updateViewButtons(activeFilters.upstream);
  activeFilters.from = from;
  activeFilters.until = until;
  const apiUrl = getAPIURL(activeFilters);
  // Changed filters start again from page 1, as the current page may no longer exist
  const filtersChanged = apiUrl !== table.ajax.url();
  // draw(false) keeps the current paging position, draw() resets to page 1
  table.ajax.url(apiUrl).draw(resetPage || filtersChanged);
}
