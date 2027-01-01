/* Pi-hole: A black hole for Internet advertisements
 *  (c) 2023 Pi-hole, LLC (https://pi-hole.net)
 *  Network-wide ad blocking via your own hardware.
 *
 *  This file is copyright under the latest version of the EUPL.
 *  Please see LICENSE file for your rights under this license. */

/* global settingsLoaded:false, utils:false, setConfigValues: false, apiFailure: false, bootstrap: false */

"use strict";

let dhcpLeaesTable = null;
let staticDHCPTable = null;
let staticLeasesLocked = false;
globalThis.toasts ??= {};

// DHCP leases tooltips
// Bootstrap 5 has no jQuery-plugin tooltip delegation, so lazily instantiate
// tooltips the first time a matching element is hovered/focused - this covers
// tooltip-triggering elements added dynamically (e.g. DHCP lease row buttons).
for (const evt of ["mouseover", "focusin"]) {
  document.body.addEventListener(
    evt,
    e => {
      const el = e.target.closest ? e.target.closest('[data-bs-toggle="tooltip"]') : null;
      if (el && !bootstrap.Tooltip.getInstance(el)) {
        // eslint-disable-next-line no-new
        new bootstrap.Tooltip(el, { container: "body", animation: false });
      }
    },
    { capture: true }
  );
}

function renderHostnameCLID(data, type) {
  // Display and search content
  if (type === "display" || type === "filter") {
    if (data === "*") {
      return "<em>---</em>";
    }

    return utils.escapeHtml(data);
  }

  // Sorting content
  return data;
}

$(() => {
  dhcpLeaesTable = $("#DHCPLeasesTable").DataTable({
    ajax: {
      url: document.body.dataset.apiurl + "/dhcp/leases",
      type: "GET",
      dataSrc: "leases",
    },
    order: [[1, "asc"]],
    columns: [
      { data: null, width: "22px" },
      { data: "ip", type: "ip-address" },
      { data: "name", render: renderHostnameCLID },
      { data: "hwaddr" },
      { data: "expires", render: utils.renderTimespan },
      { data: "clientid", render: renderHostnameCLID },
      { data: null, width: "22px", orderable: false },
    ],
    columnDefs: [
      {
        targets: 0,
        orderable: false,
        className: "select-checkbox",
        render() {
          return "";
        },
      },
      {
        targets: "_all",
        render: $.fn.dataTable.render.text(),
      },
    ],
    preDrawCallback() {
      // Every draw creates new buttons, so remove the tooltips of the current ones
      for (const button of document.querySelectorAll("#DHCPLeasesTable tbody button")) {
        bootstrap.Tooltip.getInstance(button)?.dispose();
      }
    },
    drawCallback() {
      $('button[id^="deleteLease_"]').on("click", deleteLease);

      // Hide buttons if all messages were deleted
      const hasRows = this.api().rows({ filter: "applied" }).data().length > 0;
      $(".datatable-bt").css("visibility", hasRows ? "visible" : "hidden");
    },
    rowCallback(row, data) {
      $(row).attr("data-id", data.ip);
      // Create buttons without data-* attributes in HTML
      const $deleteBtn = $(
        '<button type="button" class="btn btn-danger btn-xs"><span class="far fa-trash-alt"></span></button>'
      )
        .attr("id", "deleteLease_" + data.ip)
        .attr("data-del-ip", data.ip)
        .attr("title", "Delete lease")
        .attr("data-bs-toggle", "tooltip");
      const $copyBtn = $(
        '<button type="button" class="btn btn-secondary btn-xs copy-to-static"><span class="fa fa-fw fa-copy"></span></button>'
      )
        .attr("title", "Copy to static leases")
        .attr("data-bs-toggle", "tooltip")
        .data("hwaddr", data.hwaddr || "")
        .data("ip", data.ip || "")
        .data("hostname", data.name === "*" ? "" : data.name || "");
      const $actions = $("td:eq(6)", row).empty().append($deleteBtn);
      // IPv6 leases have no MAC address a static lease could use
      if (!staticLeasesLocked && !data.ip.includes(":")) {
        $actions.append(" ", $copyBtn);
      }
    },
    select: {
      style: "multi",
      selector: "td:not(:last-child)",
      info: false,
    },
    buttons: [
      {
        text: '<span class="far fa-square"></span>',
        titleAttr: "Select All",
        className: "btn-sm datatable-bt selectAll",
        action() {
          dhcpLeaesTable.rows({ page: "current" }).select();
        },
      },
      {
        text: '<span class="far fa-plus-square"></span>',
        titleAttr: "Select All",
        className: "btn-sm datatable-bt selectMore",
        action() {
          dhcpLeaesTable.rows({ page: "current" }).select();
        },
      },
      {
        extend: "selectNone",
        text: '<span class="far fa-check-square"></span>',
        titleAttr: "Deselect All",
        className: "btn-sm datatable-bt removeAll",
      },
      {
        text: '<span class="far fa-trash-alt"></span>',
        titleAttr: "Delete Selected",
        className: "btn-sm datatable-bt deleteSelected",
        action() {
          // For each ".selected" row ...
          $("tr.selected").each(function () {
            // ... delete the row identified by "data-id".
            delLease($(this).attr("data-id"));
          });
        },
      },
    ],
    dom:
      "<'row'<'col-sm-6'l><'col-sm-6'f>>" +
      "<'row'<'col-sm-3'B><'col-sm-9'p>>" +
      "<'row'<'col-sm-12'<'table-responsive'tr>>>" +
      "<'row'<'col-sm-3'B><'col-sm-9'p>>" +
      "<'row'<'col-sm-12'i>>",
    lengthMenu: [
      [10, 25, 50, 100, -1],
      [10, 25, 50, 100, "All"],
    ],
    language: {
      emptyTable: "No DHCP leases found.",
    },
    stateSave: true,
    stateDuration: 0,
    stateSaveCallback(settings, data) {
      utils.stateSaveCallback("dhcp-leases-table", data);
    },
    stateLoadCallback() {
      const data = utils.stateLoadCallback("dhcp-leases-table");
      // Return if not available
      if (data === null) {
        return null;
      }

      // Apply loaded state to table
      return data;
    },
  });
  dhcpLeaesTable.on("init select deselect", () => {
    utils.changeTableButtonStates(dhcpLeaesTable);
  });
});

function deleteLease() {
  // Passes the button data-del-id attribute as IP
  delLease($(this).attr("data-del-ip"));
}

function delLease(ip) {
  utils.disableAll();
  globalThis.toasts["delLease" + ip] = utils.showAlert("info", "", "Deleting lease...", ip, null);

  $.ajax({
    url: document.body.dataset.apiurl + "/dhcp/leases/" + encodeURIComponent(ip),
    method: "DELETE",
  })
    .done(response => {
      utils.enableAll();
      if (response === undefined) {
        utils.showAlert(
          "success",
          "far fa-trash-alt",
          "Successfully deleted lease",
          ip,
          globalThis.toasts["delLease" + ip]
        );
        dhcpLeaesTable.ajax.reload(null, false);
      } else {
        utils.showAlert(
          "error",
          "",
          "Error while deleting lease: " + ip,
          response.lease,
          globalThis.toasts["delLease" + ip]
        );
      }

      // Clear selection after deletion
      dhcpLeaesTable.rows().deselect();
      utils.changeTableButtonStates(dhcpLeaesTable);
    })
    .fail((jqXHR, exception) => {
      utils.enableAll();
      utils.showAlert(
        "error",
        "",
        "Error while deleting lease: " + ip,
        jqXHR.responseText,
        globalThis.toasts["delLease" + ip]
      );
      console.log(exception); // eslint-disable-line no-console
    });
}

function fillDHCPhosts(data) {
  $("#dhcp-hosts").val(data.value.join("\n"));
  if (data.flags.env_var) {
    // Only show the text, the table and the copy buttons are for editing.
    // The text stays read-only when enableAll() enables all inputs.
    staticLeasesLocked = true;
    $("#dhcp-hosts")
      .prop({ disabled: true, readOnly: true })
      .attr("title", "Disabled: Set by environment variable");
    $("#StaticDHCPTable").hide();
    $(".copy-to-static").remove();
    showLineNumbers();
    return;
  }

  // Trigger input to update the table
  $("#dhcp-hosts").trigger("input");
}

function processDHCPConfig() {
  globalThis
    .loadSettings("/dhcp")
    .done(data => {
      fillDHCPhosts(data.config.dhcp.hosts);
      setConfigValues("dhcp", "dhcp", data.config.dhcp);
      settingsLoaded();
    })
    .fail(data => {
      apiFailure(data);
    });
}

function parseStaticDHCPLine(line) {
  // Accepts: [hwaddr][,ipaddr][,hostname] (all optional, comma-separated, no advanced tokens)
  // Returns null if advanced/invalid, or {hwaddr, ipaddr, hostname}

  // If the line is empty, return an object with empty fields
  if (!line.trim()) {
    return {
      hwaddr: "",
      ipaddr: "",
      hostname: "",
    };
  }

  // Advanced if line contains id:, set:, tag, or "*":
  if (/id:|set:|tag:|\*/u.test(line)) {
    return "advanced";
  }

  // Split the line by commas and trim whitespace
  const parts = line.split(",").map(s => s.trim());

  // Advanced if there are more than 3 parts
  if (parts.length > 3) {
    return "advanced";
  }

  let hwaddr = "";
  let ipaddr = "";
  let hostname = "";

  for (const part of parts) {
    // Advanced if the part is "infinite", "ignore" or a lease time value
    if (/^(?:infinite|ignore|\d+[DHMSWdhmsw])$/u.test(part)) {
      return "advanced";
    }

    if (part.includes(":")) {
      if (part.startsWith("[") && part.endsWith("]")) {
        // Advanced if more than one IP was found
        if (ipaddr) {
          return "advanced";
        }

        // Potentially an IPv6 (we allow invalid values here. The table will highlight them)
        ipaddr = part;
      } else {
        // Advanced if more than one MAC Address was found
        if (hwaddr) {
          return "advanced";
        }

        // Potentially a MAC Address (we allow invalid values here. The table will highlight them)
        hwaddr = part;
      }
    } else if (/^[.0-9]+$/u.test(part)) {
      // Advanced if more than one IP was found
      if (ipaddr) {
        return "advanced";
      }

      // Potentially an IPv4 (we allow invalid values here. The table will highlight them)
      ipaddr = part;
    } else {
      // Advanced if more than one hostname was found
      if (hostname) {
        return "advanced";
      }

      // Potentially a hostname (we allow invalid values here. The table will highlight them)
      hostname = part;
    }
  }

  return {
    hwaddr,
    ipaddr,
    hostname,
  };
}

// Save button for each row updates only that line in the textarea
$(document).on("click", ".save-static-row", function () {
  const rowIdx = Math.trunc($(this).data("row"));
  const row = $(`tr[data-row="${rowIdx}"]`);
  let hwaddr = row.find(".static-hwaddr").text().trim();
  const ipaddr = row.find(".static-ipaddr").text().trim();
  const hostname = row.find(".static-hostname").text().trim();

  // dnsmasq takes a MAC address with dashes for a host name
  if (utils.validateMAC(hwaddr)) {
    hwaddr = hwaddr.replaceAll("-", ":");
    row.find(".static-hwaddr").text(hwaddr);
  }

  // Validate MAC and IP before saving
  const macValid = !hwaddr || utils.validateMAC(hwaddr);
  const ipValid = !ipaddr || utils.validateIPv4(ipaddr) || utils.validateIPv6Brackets(ipaddr);
  const nameValid = !hostname || utils.validateHostname(hostname);
  if (!macValid || !ipValid || !nameValid) {
    utils.showAlert(
      "error",
      "fa-times",
      "Cannot save: Invalid value found on the table",
      "Please correct the highlighted fields before saving.",
      null
    );
    return;
  }

  const lines = $("#dhcp-hosts").val().split(/\r?\n/u);
  // Only update if at least one field is non-empty
  lines[rowIdx] =
    hwaddr || ipaddr || hostname ? [hwaddr, ipaddr, hostname].filter(Boolean).join(",") : "";
  $("#dhcp-hosts").val(lines.join("\n"));

  // Update "data-original-line" to containing the new saved values
  row.attr("data-original-line", lines[rowIdx]);

  // Hide the tooltips and remove Save and Cancel buttons
  const $cancelBtn = $(this).siblings(".cancel-static-row");
  bootstrap.Tooltip.getInstance($cancelBtn[0])?.dispose();
  $cancelBtn.remove();
  bootstrap.Tooltip.getInstance(this)?.dispose();
  $(this).remove();
  // then remove highlight colors from all cells on this row
  $("td", row).blur();

  // Check if all rows were already saved (no rows are still being edited)
  if ($("#StaticDHCPTable .save-static-row").length === 0) {
    // Re-enable all table buttons
    $("#StaticDHCPTable button").prop("disabled", false);
    // and re-enable the textarea
    $("#dhcp-hosts").prop("disabled", false);
    staticDHCPTable.rows().invalidate("dom").draw(false);
  }
});

// Cancel button: restores the original line value when editing a row
$(document).on("click", ".cancel-static-row", function () {
  const rowIdx = Math.trunc($(this).data("row"));
  const row = $(`tr[data-row="${rowIdx}"]`);

  // Get the original values
  const originalLine = row.attr("data-original-line");

  if (originalLine) {
    const values = parseStaticDHCPLine(originalLine);

    // Reset with original values, ensuring index exists
    row.find(".static-hwaddr").text(values.hwaddr);
    row.find(".static-ipaddr").text(values.ipaddr);
    row.find(".static-hostname").text(values.hostname);
  } else {
    // Optional: Handle empty state, e.g., clear fields or set defaults
    row.find(".static-hwaddr, .static-ipaddr, .static-hostname").text("");
  }

  // Trigger "blur" event to remove highlight colors and titles from all cells on this row
  row.find(".static-hwaddr, .static-ipaddr, .static-hostname").blur();

  // Then hide the tooltip and remove Save and Cancel buttons
  const $saveBtn = $(this).siblings(".save-static-row");
  bootstrap.Tooltip.getInstance($saveBtn[0])?.dispose();
  $saveBtn.remove();
  bootstrap.Tooltip.getInstance(this)?.dispose();
  $(this).remove();

  // Check if all rows were already saved or canceled (no rows are still being edited)
  if ($("#StaticDHCPTable .save-static-row").length === 0) {
    // Re-enable all table buttons
    $("#StaticDHCPTable button").prop("disabled", false);
    // and re-enable the textarea
    $("#dhcp-hosts").prop("disabled", false);
    staticDHCPTable.rows().invalidate("dom").draw(false);
  }
});

// Delete button for each row removes that line from the textarea and updates the table
$(document).on("click", ".delete-static-row", function () {
  const rowIdx = Math.trunc($(this).data("row"));
  const lines = $("#dhcp-hosts").val().split(/\r?\n/u);
  lines.splice(rowIdx, 1);
  $("#dhcp-hosts").val(lines.join("\n"));
  // Hide the tooltip
  bootstrap.Tooltip.getInstance(this)?.hide();
  renderStaticDHCPTable();
});

// Add button for each row inserts a new empty line after this row
$(document).on("click", ".add-static-row", function () {
  const rowIdx = Math.trunc($(this).data("row"));
  const lines = $("#dhcp-hosts").val().split(/\r?\n/u);
  lines.splice(rowIdx + 1, 0, "");
  $("#dhcp-hosts").val(lines.join("\n"));
  // Hide the tooltip
  bootstrap.Tooltip.getInstance(this)?.hide();
  renderStaticDHCPTable(rowIdx + 1);
});

// Update table on load and whenever textarea changes
$(() => {
  processDHCPConfig();
  $("#dhcp-hosts").on("input", () => {
    // Don't rebuild the table while a row is being edited (a Save button exists),
    // otherwise unsaved cell edits would be lost
    if ($("#StaticDHCPTable .save-static-row").length > 0) {
      return;
    }

    renderStaticDHCPTable();
  });
});

// When editing a cell, disable all action buttons except the save button in the current row
$(document).on("focus input", "#StaticDHCPTable td[contenteditable]", function () {
  const row = $(this).closest("tr");
  // Disable all action buttons in all rows
  $("#StaticDHCPTable .delete-static-row, #StaticDHCPTable .add-static-row").prop("disabled", true);

  // Add save button (a hint asking to click on the button will be shown below the table - CSS pseudo-element)
  if (row.find(".save-static-row").length === 0) {
    const idx = row.attr("data-row");
    const saveBtn = $(
      '<button type="button" class="btn btn-success btn-xs save-static-row"><span class="fa fa-fw fa-check"></span></button>'
    )
      .attr("data-row", idx)
      .attr("title", "Confirm changes to this line")
      .attr("data-bs-toggle", "tooltip");
    const cancelBtn = $(
      '<button type="button" class="btn btn-warning btn-xs cancel-static-row"><span class="fa fa-fw fa-undo"></span></button>'
    )
      .attr("data-row", idx)
      .attr("title", "Cancel changes and restore original values")
      .attr("data-bs-toggle", "tooltip");

    // Add the save button to the actions column
    row.find("td").last().prepend(saveBtn, " ", cancelBtn, " ");

    // Disable the textarea to avoid losing unsaved changes to the table
    $("#dhcp-hosts").prop("disabled", true);
  }
});

// On table redraw, ensure all buttons are enabled and hints are removed
function renderStaticDHCPTable(focusRow) {
  const page = staticDHCPTable?.page();
  const rows = [];
  const lines = $("#dhcp-hosts").val().split(/\r?\n/u);
  for (const [idx, line] of lines.entries()) {
    const parsed = parseStaticDHCPLine(line);

    const delBtn = $(
      '<button type="button" class="btn btn-danger btn-xs delete-static-row"><span class="fa fa-fw fa-trash"></span></button>'
    )
      .attr("data-row", idx)
      .attr("title", "Delete this line")
      .attr("data-bs-toggle", "tooltip");

    const addBtn = $(
      '<button type="button" class="btn btn-primary btn-xs add-static-row"><span class="fa fa-fw fa-plus"></span></button>'
    )
      .attr("data-row", idx)
      .attr("title", "Add new line after this")
      .attr("data-bs-toggle", "tooltip");

    // Create the new row - store the original data, in case we need to restore the values
    const tr = $("<tr></tr>").attr("data-row", idx).attr("data-original-line", line);

    if (parsed === "advanced") {
      tr.addClass("table-warning").append(
        $("<td></td>").append($("<em></em>").text(`Advanced settings present in line ${idx + 1}`)),
        "<td></td><td></td>"
      );
    } else {
      const cell = '<td contenteditable="true"></td>';

      // Populate the 3 cells. Validate and highlight in case of failure
      const tdHwaddr = $(cell).addClass("static-hwaddr").text(parsed.hwaddr);
      if (parsed.hwaddr && !utils.validateMAC(parsed.hwaddr)) {
        tdHwaddr.addClass("table-danger");
      }

      const tdIpaddr = $(cell).addClass("static-ipaddr").text(parsed.ipaddr);
      if (
        parsed.ipaddr &&
        !(utils.validateIPv4(parsed.ipaddr) || utils.validateIPv6Brackets(parsed.ipaddr))
      ) {
        tdIpaddr.addClass("table-danger");
      }

      const tdHostname = $(cell).addClass("static-hostname").text(parsed.hostname);
      if (parsed.hostname && !utils.validateHostname(parsed.hostname)) {
        tdHostname.addClass("table-danger");
      }

      // Append 3 cells containing parsed values
      tr.append(tdHwaddr, tdIpaddr, tdHostname);
    }

    // Append a last cell containing the buttons
    tr.append($('<td class="actions"></td>').append(delBtn, " ", addBtn));

    rows.push(tr[0]);
  }

  staticDHCPTable ??= $("#StaticDHCPTable").DataTable({
    order: [[1, "asc"]],
    columnDefs: [
      { targets: 1, type: "ip-address" },
      { targets: 3, orderable: false, searchable: false },
    ],
    // Do not detach a row with unsaved edits when sorting, filtering or paging.
    preDrawCallback() {
      return $("#StaticDHCPTable .save-static-row").length === 0;
    },
    lengthMenu: [
      [10, 25, 50, 100, -1],
      [10, 25, 50, 100, "All"],
    ],
    stateSave: true,
    stateDuration: 0,
    stateSaveCallback(settings, data) {
      utils.stateSaveCallback("static-dhcp-table", data);
    },
    stateLoadCallback() {
      return utils.stateLoadCallback("static-dhcp-table");
    },
  });

  // Keep the search, ordering and controls while replacing the rows from the textarea.
  staticDHCPTable.clear().rows.add(rows).draw(false);
  if (focusRow === undefined) {
    if (page !== undefined && page >= staticDHCPTable.page.info().pages) {
      staticDHCPTable.page("last").draw("page");
    }
  } else {
    // A new blank row may not match the current filter or sort next to its source.
    staticDHCPTable.search("").draw();
    const row = staticDHCPTable.row(`tr[data-row="${focusRow}"]`);
    const position = staticDHCPTable
      .rows({ order: "applied", search: "applied" })
      .indexes()
      .indexOf(row.index());
    const length = staticDHCPTable.page.len();
    staticDHCPTable.page(length === -1 ? 0 : Math.floor(position / length)).draw("page");
    $(row.node()).find("td:first").focus();
  }

  showLineNumbers();
}

// Copy button for each lease row copies the lease as a new static lease line
$(document).on("click", ".copy-to-static", function () {
  // Refuse while a static row is being edited, to not discard unsaved changes
  if ($("#StaticDHCPTable .save-static-row").length > 0) {
    utils.showAlert(
      "warning",
      "",
      "Finish editing first",
      "Please confirm or cancel the row you are editing before copying a lease.",
      null
    );
    return;
  }

  const hwaddr = $(this).data("hwaddr") || "";
  const ip = $(this).data("ip") || "";
  const hostname = $(this).data("hostname") || "";
  const line = [hwaddr, ip, hostname].filter(Boolean).join(",");
  const textarea = $("#dhcp-hosts");
  const val = textarea.val();
  // dnsmasq refuses more than one line with the same IP address
  if (val.split(/[\n,]/u).some(part => part.trim() === ip)) {
    utils.showAlert("info", "", "Already a static lease", ip, null);
    return;
  }

  textarea.val(val ? val + "\n" + line : line).trigger("input");
  utils.showAlert("info", "", "Lease copied", "Click Save & Apply to keep it", null);
});

// Add line numbers to the textarea for static DHCP hosts
function showLineNumbers() {
  updateLineNumbers(true);
  syncScroll();
}

function updateLineNumbers(force) {
  const textarea = document.getElementById("dhcp-hosts");
  const linesElem = document.getElementById("dhcp-hosts-lines");
  updateLineNumbers.lastLineCount ||= 0;

  if (!textarea || !linesElem) {
    return;
  }

  const lines = textarea.value.split("\n").length || 1;
  if (!force && lines === updateLineNumbers.lastLineCount) {
    return;
  }

  updateLineNumbers.lastLineCount = lines;
  let html = "";
  for (let i = 1; i <= lines; i++) {
    html += i + "<br>";
  }

  linesElem.innerHTML = html;
  // Apply the same styles to the lines element as the textarea
  for (const property of [
    "fontFamily",
    "fontSize",
    "fontWeight",
    "letterSpacing",
    "lineHeight",
    "padding",
  ]) {
    linesElem.style[property] = getComputedStyle(textarea)[property];
  }

  // Update "--num-lines" variable and let CSS handle the height
  $(".dhcp-hosts-wrapper").css("--num-lines", lines);
}

function syncScroll() {
  document.getElementById("dhcp-hosts-lines").scrollTop =
    document.getElementById("dhcp-hosts").scrollTop;
}

document.getElementById("dhcp-hosts").addEventListener("scroll", syncScroll);

document.getElementById("dhcp-hosts").addEventListener("input", () => {
  updateLineNumbers(false);
});

window.addEventListener("resize", () => {
  updateLineNumbers(true);
});

$(document).on("input blur paste", "#StaticDHCPTable td.static-hwaddr", function () {
  const val = $(this).text().trim();
  if (val && !utils.validateMAC(val)) {
    $(this).addClass("table-danger");
    $(this).attr("title", "Invalid MAC address format");
  } else {
    $(this).removeClass("table-danger");
    $(this).attr("title", "");
  }
});

$(document).on("input blur paste", "#StaticDHCPTable td.static-ipaddr", function () {
  const val = $(this).text().trim();
  if (val && !(utils.validateIPv4(val) || utils.validateIPv6Brackets(val))) {
    $(this).addClass("table-danger");
    $(this).attr("title", "Invalid IP address format");
  } else {
    $(this).removeClass("table-danger");
    $(this).attr("title", "");
  }
});

$(document).on("input blur paste", "#StaticDHCPTable td.static-hostname", function () {
  const val = $(this).text().trim();
  if (val && !utils.validateHostname(val)) {
    $(this).addClass("table-danger");
    $(this).attr(
      "title",
      "Invalid hostname: letters, digits, hyphens, dots, and underscores allowed"
    );
  } else {
    $(this).removeClass("table-danger");
    $(this).attr("title", "");
  }
});
