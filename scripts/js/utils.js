/* Pi-hole: A black hole for Internet advertisements
 *  (c) 2020 Pi-hole, LLC (https://pi-hole.net)
 *  Network-wide ad blocking via your own hardware.
 *
 *  This file is copyright under the latest version of the EUPL.
 *  Please see LICENSE file for your rights under this license. */

/* global moment:false, apiFailure: false, updateFtlInfo: false, NProgress:false, WaitMe:false, TomSelect: false, bootstrap: false */

"use strict";
globalThis.toasts ??= {};

$(() => {
  // CSRF protection for AJAX requests, this has to be configured globally
  // because we are using the jQuery $.ajax() function directly in some cases
  // Furthermore, has this to be done before any AJAX request is made so that
  // the CSRF token is sent along with each request to the API
  $.ajaxSetup({
    headers: { "X-CSRF-TOKEN": $('meta[name="csrf-token"]').attr("content") },
  });
});

/**
 * Decode a base64 string to UTF-8 text using native browser APIs
 * This is the replacement for the deprecated atob() function
 * @param {string} base64 - Base64 encoded string
 * @returns {string} Decoded UTF-8 string
 */
function base64ToString(base64) {
  // Remove padding and whitespace
  const cleanBase64 = base64.replaceAll(/[=\s]/gu, "");
  const base64Chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

  // Decode base64 to bytes
  const bytes = [];
  for (let i = 0; i < cleanBase64.length; i += 4) {
    const encoded1 = base64Chars.indexOf(cleanBase64[i]);
    const encoded2 = base64Chars.indexOf(cleanBase64[i + 1]);
    const encoded3 = base64Chars.indexOf(cleanBase64[i + 2]);
    const encoded4 = base64Chars.indexOf(cleanBase64[i + 3]);

    /* eslint-disable no-bitwise -- Bitwise operations required for base64 decoding */
    bytes.push((encoded1 << 2) | (encoded2 >> 4));
    if (encoded3 !== -1) {
      bytes.push(((encoded2 & 15) << 4) | (encoded3 >> 2));
    }

    if (encoded4 !== -1) {
      bytes.push(((encoded3 & 3) << 6) | encoded4);
    }
    /* eslint-enable no-bitwise */
  }

  // Decode bytes as UTF-8
  return new TextDecoder().decode(new Uint8Array(bytes));
}

// Credit: https://stackoverflow.com/a/4835406
function escapeHtml(text) {
  // Return early when text is not a string
  if (typeof text !== "string") {
    return text;
  }

  const map = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;",
  };

  return text.replaceAll(/[&<>"']/gu, m => map[m]);
}

function unescapeHtml(text) {
  if (text === null) {
    return null;
  }

  const map = {
    "&amp;": "&",
    "&lt;": "<",
    "&gt;": ">",
    "&quot;": '"',
    "&#039;": "'",
    "&Uuml;": "Ü",
    "&uuml;": "ü",
    "&Auml;": "Ä",
    "&auml;": "ä",
    "&Ouml;": "Ö",
    "&ouml;": "ö",
    "&szlig;": "ß",
  };

  return text.replaceAll(
    /&(?:amp|lt|gt|quot|#039|Uuml|uuml|Auml|auml|Ouml|ouml|szlig);/gu,
    m => map[m]
  );
}

function padNumber(num) {
  return ("00" + num).substr(-2, 2);
}

// Gets ToastContainer if it exists, otherwise creates a new one and return it
function getOrCreateToastContainer() {
  const existing =
    document.getElementById("toast-container") || document.querySelector(".toast-container");

  if (existing !== null) {
    return existing;
  }

  const container = document.createElement("div");
  container.className = "toast-container position-fixed top-0 end-0 p-3";
  container.id = "toast-container";
  container.style.zIndex = "9999";
  document.body.append(container);

  return container;
}

// Set the toast element's properties
function createToast(alertState) {
  let clsName = alertState.type;
  if (alertState.type === "error") {
    clsName = "danger";
  }

  const toast = document.createElement("div");
  toast.className = `toast toast-${clsName} overflow-hidden`;
  toast.dataset.toastType = alertState.type;
  toast.dataset.bsAutohide = String(alertState.autohide);
  toast.dataset.bsDelay = String(alertState.delay);
  toast.setAttribute("role", alertState.role);
  toast.setAttribute("aria-live", alertState.live);
  toast.setAttribute("aria-atomic", alertState.ariaAtomic);

  const content = document.createElement("div");
  content.className = "d-flex flex-column";
  const header = document.createElement("div");
  header.className = "toast-header";

  if (alertState.icon !== "") {
    const icon = document.createElement("i");
    icon.className = `${alertState.icon} me-2`;
    icon.setAttribute("aria-hidden", "true");
    header.append(icon);
  }

  const title = document.createElement("strong");
  title.className = "me-auto";
  // Title is already escaped in showAlert() function, so we can safely set it as innerHTML
  title.innerHTML = alertState.title;

  const closeButton = document.createElement("button");
  closeButton.type = "button";
  closeButton.className = "btn-close ms-2 mb-auto";
  closeButton.dataset.bsDismiss = "toast";
  closeButton.setAttribute("aria-label", "Close");

  header.append(title, closeButton);

  // Only create toast-body if there is a message
  if (alertState.message !== "") {
    const body = document.createElement("div");
    body.className = "toast-body";

    const message = document.createElement("div");
    message.className = "toast-message flex-grow-1";
    message.style.whiteSpace = "pre-line";
    message.style.overflowWrap = "anywhere";

    // Message is already escaped in showAlert() function, so we can safely set it as innerHTML
    message.innerHTML = alertState.message;
    body.append(message);

    content.append(header, body);
  } else {
    content.append(header);
  }

  toast.append(content);

  return toast;
}

function showAlert(type, icon, title, message, oldToastInstance = null) {
  // sets all properties of the alertState object based on the type of alert and the provided parameters
  const alertState = {
    title: escapeHtml(title),
    message: escapeHtml(message ?? ""),
    icon,
    type,
    animation: true,
    delay: 5000, // default value
    autohide: true,
    role: "status",
    live: "polite",
    ariaAtomic: "true",
  };

  switch (type) {
    case "info":
      alertState.icon = icon !== null && icon.length > 0 ? icon : "fas fa-clock";
      break;
    case "success":
      break;
    case "warning":
      alertState.icon = "fas fa-exclamation-triangle";
      alertState.delay *= 2;
      break;
    case "error":
      alertState.icon = "fas fa-times";
      if (title.length === 0) {
        alertState.title = "Error, something went wrong!";
      }

      alertState.delay *= 2;
      alertState.role = "alert";
      alertState.live = "assertive";

      // If the message is an API object, nicely format the error message
      // Try to parse message as JSON
      try {
        const data = JSON.parse(message);
        console.log(data); // eslint-disable-line no-console
        if (data.error !== undefined) {
          alertState.title = escapeHtml(data.error.message);

          if (data.error.hint !== null) {
            alertState.message = escapeHtml(data.error.hint);
          }
        }
      } catch {
        // Do nothing
      }

      break;
    default:
      // Case not handled, do nothing
      console.log("Unknown alert type: " + type); // eslint-disable-line no-console
      return;
  }

  let toastElement;
  // Get or create the toast container
  const container = getOrCreateToastContainer();

  // If an old toast instance is provided and still shown, replace it with a new one, otherwise create a new toast
  if (oldToastInstance?.isShown()) {
    // Get the old DOM element
    const oldToastElement = oldToastInstance._element;

    // Create the replacement element
    toastElement = createToast(alertState);

    // Replace old element with new element
    oldToastElement.replaceWith(toastElement);

    // Hide the old Bootstrap instance
    // This will trigger the "hidden.bs.toast" event, and the event listener will remove the old element and dispose of the instance
    oldToastInstance.hide();
  } else {
    // No existing toast — create a new one
    toastElement = createToast(alertState);
    // Prepend the toast element to the container so that new toasts appear at the top
    container.prepend(toastElement);
  }

  const toastInstance = bootstrap.Toast.getOrCreateInstance(toastElement);

  // Remove the toast element from the DOM when it is hidden, and dispose of the Bootstrap toast instance to free up resources
  toastElement.addEventListener(
    "hidden.bs.toast",
    () => {
      toastElement.remove();
      toastInstance.dispose();
    },
    { once: true }
  );

  toastInstance.show();
  return toastInstance;
}

function datetime(date, html, humanReadable) {
  if (date === 0 && humanReadable) {
    return "Never";
  }

  const format =
    html === false ? "Y-MM-DD HH:mm:ss z" : "Y-MM-DD [<br class='d-xl-none'>]HH:mm:ss z";
  const timestr = moment.unix(Math.floor(date)).format(format).trim();
  return humanReadable
    ? '<span title="' + timestr + '">' + moment.unix(Math.floor(date)).fromNow() + "</span>"
    : timestr;
}

function datetimeRelative(date) {
  return moment.unix(Math.floor(date)).fromNow();
}

function disableAll() {
  $("input").prop("disabled", true);
  $("select").prop("disabled", true);
  $("button").prop("disabled", true);
  $("textarea").prop("disabled", true);
}

function enableAll() {
  $("input").prop("disabled", false);
  $("select").prop("disabled", false);
  $("button").prop("disabled", false);
  $("textarea").prop("disabled", false);

  // Enable custom input field only if applicable
  const ip = $("#select") ? $("#select").val() : null;
  if (ip !== null && ip !== "custom") {
    $("#ip-custom").prop("disabled", true);
  }
}

// Pi-hole IPv4/CIDR validator by DL6ER, see regexr.com/50csh
function validateIPv4CIDR(ip) {
  // One IPv4 element is 8bit: 0 - 255
  const ipv4elem = "(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]?|0)";

  // CIDR for IPv4 is 1 - 32 bit (optional)
  const v4cidr = "(?:\\/(?:[1-9]|[1-2][0-9]|3[0-2])){0,1}";

  // Build the complete IPv4/CIDR validator
  // Format: xxx.xxx.xxx.xxx[/yy] where each xxx is 0-255 and optional yy is 1-32
  const ipv4validator = new RegExp(
    `^${ipv4elem}\\.${ipv4elem}\\.${ipv4elem}\\.${ipv4elem}${v4cidr}$`,
    "u"
  );

  return ipv4validator.test(ip);
}

function validateIPv4(ip) {
  // Add pseudo-CIDR to the IPv4
  const ipv4WithCIDR = ip.includes("/") ? ip : ip + "/32";
  // Validate the IPv4/CIDR
  return validateIPv4CIDR(ipv4WithCIDR);
}

// Pi-hole IPv6/CIDR validator by DL6ER, see regexr.com/50csn
function validateIPv6CIDR(ip) {
  // One IPv6 element is 16bit: 0000 - FFFF
  const ipv6elem = "[0-9a-f]{1,4}";

  // CIDR for IPv6 is 1-128 bit (optional)
  const v6cidr = "(?:\\/(?:[1-9]|[1-9][0-9]|1[0-1][0-9]|12[0-8])){0,1}";

  const ipv6validator = new RegExp(
    // eslint-disable-next-line regexp/no-useless-non-capturing-group, regexp/no-unused-capturing-group, regexp/prefer-named-capture-group
    `^(((?:${ipv6elem}))*((?::${ipv6elem}))*::((?:${ipv6elem}))*((?::${ipv6elem}))*|((?:${ipv6elem}))((?::${ipv6elem})){7})${v6cidr}$`,
    "iu"
  );

  return ipv6validator.test(ip);
}

function validateIPv6(ip) {
  // Add pseudo-CIDR to the IPv6
  const ipv6WithCIDR = ip.includes("/") ? ip : ip + "/128";
  // Validate the IPv6/CIDR
  return validateIPv6CIDR(ipv6WithCIDR);
}

function validateIPv6Brackets(ip) {
  const trimmedIp = ip.trim();
  // Check if the IPv6 is enclosed in brackets and return in case of failure
  if (!trimmedIp.startsWith("[") || !trimmedIp.endsWith("]")) {
    return false;
  }

  // Strip brackets before validating the IPv6
  const ipWithoutBrackets = trimmedIp.slice(1, -1);
  // Validate the ip
  return validateIPv6(ipWithoutBrackets);
}

function validatePort(port) {
  // Ports containing spaces are not valid
  if (port.trim() !== port) {
    return false;
  }

  // Check if the port is an integer and within the valid network port range
  const portNum = Number(port);
  return Number.isSafeInteger(portNum) && portNum >= 1 && portNum <= 65_535;
}

// Validates the IPv4 server address used by dns.revServers, with an optional port
function validateIPv4WithPort(ip) {
  // If a slash is present, it's a network range, not a server IP
  if (ip.includes("/")) {
    return false;
  }

  // The port is optional
  // If no "#" is present, validate just the IP
  if (!ip.includes("#")) {
    return validateIPv4(ip);
  }

  const parts = ip.split("#");
  if (parts.length !== 2) {
    return false;
  }

  const [ipv4, port] = parts;

  // Validate IP and port
  return validateIPv4(ipv4) && validatePort(port);
}

// Validates the IPv6 server address used by dns.revServers, with an optional port
function validateIPv6WithPort(ip) {
  // If a slash is present, it's a network range, not a server IP
  if (ip.includes("/")) {
    return false;
  }

  // The port is optional
  // If no "#" is present, validate just the IP
  if (!ip.includes("#")) {
    return validateIPv6(ip);
  }

  const parts = ip.split("#");
  if (parts.length !== 2) {
    return false;
  }

  const [ipv6, port] = parts;

  // Validate IP and port
  return validateIPv6(ipv6) && validatePort(port);
}

function validateMAC(mac) {
  // Format: xx:xx:xx:xx:xx:xx where each xx is 0-9 or a-f (case insensitive)
  // Also allows dashes as separator, e.g. xx-xx-xx-xx-xx-xx
  // eslint-disable-next-line regexp/no-useless-non-capturing-group, regexp/prefer-named-capture-group
  const macvalidator = /^(?:[\da-f]{2}([:-]))(?:[\da-f]{2}\1){4}[\da-f]{2}$/iu;
  return macvalidator.test(mac.trim());
}

function validateClientPattern(name) {
  // A client that is neither an IP/subnet nor a MAC address can only be a host
  // name or an interface (prefaced with a colon). FTL matches both verbatim and
  // only ever records names built from these characters, so anything else can
  // never describe a client.
  const clientValidator = /^:?[\w.-]+$/u;
  return clientValidator.test(name.trim());
}

function validateHostname(name) {
  // These end up in comma-separated dnsmasq config lines, so a space or a comma
  // is never acceptable. The rest is what dnsmasq's legal_hostname() takes: an
  // alphanumeric first character, then letters, digits, hyphens, underscores
  // and dots.
  const hostnameValidator = /^[a-zA-Z0-9][\w.-]*$/u;
  return hostnameValidator.test(name.trim());
}

/**
 * Create a Tom Select multi-select out of a <select multiple> element, with
 * "Select all"/"Select none" actions injected into the dropdown (bootstrap-
 * select used to provide this via its actionsBox option).
 * @param {HTMLElement|jQuery} selectEl - The <select multiple> element (or a jQuery wrapper around it)
 * @param {object} [options] - Extra options merged into the Tom Select config
 * @returns {TomSelect} The created Tom Select instance
 */
function createGroupSelect(selectEl, options = {}) {
  const el = selectEl instanceof HTMLElement ? selectEl : selectEl[0];
  const allValues = [...el.options].map(option => option.value);

  const ts = new TomSelect(el, {
    plugins: ["remove_button"],
    create: false,
    placeholder: "none selected",
    // Tom Select keeps the placeholder visible on multi-selects by default;
    // hide it once at least one group is selected so the "none selected"
    // hint does not sit below the selected item chips.
    hidePlaceholder: true,
    // Render the dropdown into <body> instead of nesting it in the table
    // cell, since ancestors like .table-responsive/.card clip overflow and
    // would otherwise cut it off (bootstrap-select used container: "body"
    // for the same reason).
    dropdownParent: "body",
    ...options,
  });

  const actionsBox = document.createElement("div");
  actionsBox.className = "ts-actions-box";
  actionsBox.innerHTML =
    '<div class="btn-group btn-group-sm">' +
    '<button type="button" class="btn btn-secondary btn-sm select-all">All</button>' +
    '<button type="button" class="btn btn-secondary btn-sm select-none">None</button>' +
    "</div>";
  actionsBox.querySelector(".select-all").addEventListener("click", () => {
    ts.setValue(allValues);
  });
  actionsBox.querySelector(".select-none").addEventListener("click", () => {
    ts.clear();
  });
  ts.dropdown.prepend(actionsBox);

  return ts;
}

const backupStorage = {};
function stateSaveCallback(itemName, data) {
  if (localStorage === null) {
    backupStorage[itemName] = JSON.stringify(data);
  } else {
    localStorage.setItem(itemName, JSON.stringify(data));
  }
}

function stateLoadCallback(itemName) {
  let data;
  // Receive previous state from client's local storage area
  if (localStorage === null) {
    const item = backupStorage[itemName];
    data = item === "undefined" ? null : item;
  } else {
    data = localStorage.getItem(itemName);
  }

  // Return if not available
  if (data === null) {
    return null;
  }

  // Parse JSON string
  data = JSON.parse(data);

  // Clear possible filtering settings
  for (const column of Object.values(data.columns)) {
    column.search.search = "";
  }

  // Always start on the first page to show most recent queries
  data.start = 0;
  // Always start with empty search field
  data.search.search = "";
  // Apply loaded state to table
  return data;
}

function addFromQueryLog(domain, list) {
  const listtype = list === "allow" ? "Allowlist" : "Denylist";

  disableAll();
  globalThis.toasts.addFromQueryLog = showAlert(
    "info",
    "",
    "Adding from Query Log",
    `Adding ${domain} to the ${listtype}...`,
    null
  );

  $.ajax({
    url: document.body.dataset.apiurl + "/domains/" + list + "/exact",
    method: "post",
    dataType: "json",
    processData: false,
    contentType: "application/json; charset=utf-8",
    data: JSON.stringify({
      domain,
      comment: "Added from Query Log",
      type: list,
      kind: "exact",
    }),
    success(response) {
      enableAll();
      if ("domains" in response && response.domains.length > 0) {
        // Success
        showAlert(
          "success",
          "fas fa-plus",
          "Added from Query Log",
          `${domain} successfully added to the ${listtype}`,
          globalThis.toasts.addFromQueryLog
        );

        // Update domains counter in the menu
        updateFtlInfo();
      } else {
        // Failure
        showAlert(
          "error",
          "",
          `Failure adding ${domain} to ${listtype}`,
          response.message,
          globalThis.toasts.addFromQueryLog
        );
      }
    },
    error(xhr) {
      // A duplicate domain (or any other database error) comes back as an
      // HTTP error carrying a JSON body - show its message instead of the
      // generic network error, e.g. "The item is already present"
      let apiError = xhr.responseJSON && xhr.responseJSON.error;
      if (!apiError && xhr.responseText) {
        try {
          apiError = JSON.parse(xhr.responseText).error;
        } catch {
          // Not a JSON response, treat as a genuine network error
        }
      }

      let errorMsg = "Timeout or Network Connection Error!";
      if (apiError) {
        errorMsg = apiError.hint || apiError.message;
      }

      enableAll();
      showAlert(
        "error",
        "",
        `Failure adding ${domain} to ${listtype}`,
        errorMsg,
        globalThis.toasts.addFromQueryLog
      );
    },
  });
}

// Helper functions to format the progress bars used on the Dashboard and Long-term Lists
function toPercent(number, fractionDigits = 0) {
  const userLocale = navigator.language || "en-US";
  return new Intl.NumberFormat(userLocale, {
    style: "percent",
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  }).format(number / 100);
}

function colorBar(percentage, total, cssClass) {
  const formattedPercentage = toPercent(percentage, 1);
  const title = `${formattedPercentage} of ${total}`;
  const bar = `<div class="progress-bar ${cssClass}" style="width: ${percentage}%"></div>`;
  return `<div class="progress progress-sm" title="${title}"> ${bar} </div>`;
}

function checkMessages() {
  $.ajax({
    url: document.body.dataset.apiurl + "/info/messages/count",
    method: "GET",
    dataType: "json",
  })
    .done(data => {
      if (data.count > 0) {
        const more = '\nAccess "Tools/Pi-hole diagnosis" for further details.';
        const title =
          data.count > 1
            ? "There are " + data.count + " warnings." + more
            : "There is one warning." + more;

        $(".warning-count").prop("title", title);
        $(".warning-count").text(data.count);
        $(".warning-count").removeClass("d-none");
      } else {
        $(".warning-count").addClass("d-none");
      }
    })
    .fail(data => {
      $(".warning-count").addClass("d-none");
      apiFailure(data);
    });
}

function doLogout(url) {
  $.ajax({
    url: document.body.dataset.apiurl + "/auth",
    method: "DELETE",
  }).always(() => {
    location.assign(url);
  });
}

function renderTimestamp(data, type) {
  // Display and search content
  if (type === "display" || type === "filter") {
    return datetime(data, false, false);
  }

  // Sorting content
  return data;
}

function renderTimespan(data, type) {
  // Display and search content
  if (type === "display" || type === "filter") {
    return datetime(data, false, true);
  }

  // Sorting content
  return data;
}

// Show only the appropriate delete buttons in datatables
function changeTableButtonStates(table) {
  const selectAllElements = document.querySelectorAll(".selectAll");
  const selectMoreElements = document.querySelectorAll(".selectMore");
  const removeAllElements = document.querySelectorAll(".removeAll");
  const deleteSelectedElements = document.querySelectorAll(".deleteSelected");

  const allRows = table.rows({ filter: "applied" }).data().length;
  const pageLength = table.page.len();
  const selectedRows = table.rows(".selected").data().length;

  if (selectedRows === 0) {
    // Nothing selected
    for (const el of selectAllElements) {
      el.classList.remove("d-none");
    }

    for (const el of selectMoreElements) {
      el.classList.add("d-none");
    }

    for (const el of removeAllElements) {
      el.classList.add("d-none");
    }

    for (const el of deleteSelectedElements) {
      el.classList.add("d-none");
    }
  } else if (selectedRows >= pageLength || selectedRows === allRows) {
    // Whole page is selected (or all available messages were selected)
    for (const el of selectAllElements) {
      el.classList.add("d-none");
    }

    for (const el of selectMoreElements) {
      el.classList.add("d-none");
    }

    for (const el of removeAllElements) {
      el.classList.remove("d-none");
    }

    for (const el of deleteSelectedElements) {
      el.classList.remove("d-none");
    }
  } else {
    // Some rows are selected, but not all
    for (const el of selectAllElements) {
      el.classList.add("d-none");
    }

    for (const el of selectMoreElements) {
      el.classList.remove("d-none");
    }

    for (const el of removeAllElements) {
      el.classList.add("d-none");
    }

    for (const el of deleteSelectedElements) {
      el.classList.remove("d-none");
    }
  }
}

function getCSSval(cssclass, cssproperty) {
  const elem = $("<div class='" + cssclass + "'></div>");
  const val = elem.appendTo("body").css(cssproperty);
  elem.remove();
  return val;
}

function parseQueryString() {
  const params = new URLSearchParams(location.search);
  return Object.fromEntries(params);
}

// Six hex digits per code point, not four: code points go up to U+10FFFF, so
// four digits only cover the basic multilingual plane. Anything above it (e.g.
// emoji) would be encoded as a wider group that hexDecode() cannot split off
// again, garbling the rest of the string. Both functions must agree on six.
function hexEncode(text) {
  if (typeof text !== "string" || text.length === 0) {
    return "";
  }

  return [...text].map(char => char.codePointAt(0).toString(16).padStart(6, "0")).join("");
}

function hexDecode(text) {
  if (typeof text !== "string" || text.length === 0) {
    return "";
  }

  const hexes = text.match(/.{1,6}/gu);
  if (!hexes || hexes.length === 0) {
    return "";
  }

  return hexes.map(hex => String.fromCodePoint(Number.parseInt(hex, 16))).join("");
}

function listsAlert(type, items, data, oldToastInstance) {
  // Show simple success message if there is no "processed" object in "data" or
  // if all items were processed successfully
  const successLength = data.processed.success.length;

  if (data.processed === undefined || successLength === items.length) {
    showAlert(
      "success",
      "fas fa-plus",
      "Successfully added " + type + (items.length !== 1 ? "s" : ""),
      items.join(", "),
      oldToastInstance
    );
    return;
  }

  const errorsLength = data.processed.errors.length;

  // Show a more detailed message if there is a "processed" object in "data" and
  // not all items were processed successfully
  let message = "";

  // Show a list of successful items if there are any
  if (successLength > 0) {
    message +=
      "Successfully added " + successLength + " " + type + (successLength !== 1 ? "s" : "") + ":";

    // Loop over data.processed.success and print "item"
    for (const item of Object.values(data.processed.success)) {
      message += "\n- " + item.item;
    }
  }

  // Add a line break if there are both successful and failed items
  if (successLength > 0 && errorsLength > 0) {
    message += "\n\n";
  }

  // Show a list of failed items if there are any
  if (errorsLength > 0) {
    message +=
      "Failed to add " + errorsLength + " " + type + (errorsLength !== 1 ? "s" : "") + ":\n";

    // Loop over data.processed.errors and print "item: error"
    for (const errorItem of Object.values(data.processed.errors)) {
      let error = errorItem.error;
      // Replace some error messages with a more user-friendly text
      if (error.includes("UNIQUE constraint failed")) {
        error = "Already present";
      }

      message += `\n- ${errorItem.item}: ${error}`;
    }
  }

  // Show the warning message
  const total = successLength + errorsLength;
  const processed = "(" + total + " " + type + (total !== 1 ? "s" : "") + " processed)";
  showAlert(
    "warning",
    "fas fa-exclamation-triangle",
    "Some " + type + (items.length !== 1 ? "s" : "") + " could not be added " + processed,
    message,
    oldToastInstance
  );
}

let waitMe = null;
// Callback function for the loading overlay timeout
function loadingOverlayTimeoutCallback(reloadAfterTimeout) {
  // Try to ping FTL to see if it finished restarting
  $.ajax({
    url: document.body.dataset.apiurl + "/info/login",
    method: "GET",
    cache: false,
    dataType: "json",
  })
    .done(() => {
      // FTL is running again, hide loading overlay
      NProgress.done();
      if (reloadAfterTimeout) {
        location.reload();
      } else {
        waitMe.hide();
      }
    })
    .fail(() => {
      // FTL is not running yet, try again in 500ms
      setTimeout(loadingOverlayTimeoutCallback, 500, reloadAfterTimeout);
    });
}

function loadingOverlay(reloadAfterTimeout = false) {
  NProgress.start();
  waitMe = new WaitMe(".app-wrapper", {
    effect: "bounce",
    text: "Pi-hole is currently applying your changes...",
    bg: "rgba(0,0,0,0.7)",
    color: "#fff",
    maxSize: "",
    textPos: "vertical",
  });
  // Start checking for FTL status after 2 seconds
  setTimeout(loadingOverlayTimeoutCallback, 2000, reloadAfterTimeout);

  return true;
}

// Function that calls a function only if the page is currently visible. This is
// useful to prevent unnecessary API calls when the page is not visible (e.g.
// when the user is on another tab).
function callIfVisible(func) {
  if (document.hidden) {
    // Page is not visible, try again in 1 second
    setTimeout(callIfVisible, 1000, func);
    return;
  }

  // Page is visible, call function instead
  func();
}

// Timer that calls a function after <interval> milliseconds but only if the
// page is currently visible. We cancel possibly running timers for the same
// function before starting a new one to prevent multiple timers running at
// the same time causing unnecessary identical API calls when the page is
// visible again.
function setTimer(func, interval) {
  // Cancel possibly running timer
  clearTimeout(func.timer);
  // Start new timer
  func.timer = setTimeout(callIfVisible, interval, func);
}

// Same as setTimer() but calls the function every <interval> milliseconds
function setInter(func, interval) {
  // Cancel possibly running timer
  clearTimeout(func.timer);
  // Start new timer
  func.timer = setTimeout(callIfVisible, interval, func);
  // Restart timer
  setTimeout(setInter, interval, func, interval);
}

/**
 * Toggle or set the collapse state of a card element
 * @param {HTMLElement} card - The card element
 * @param {boolean} [expand=true] - Whether to expand (true) or collapse (false) the card
 */
// Not using the AdminLTE API so that the expansion is not animated
// Otherwise, we could use `CardWidget.getOrCreateInstance(customCard).expand()`
function toggleBoxCollapse(card, expand = true) {
  if (!card) {
    return;
  }

  card.classList.toggle("collapsed-card", !expand);
}

// Ask before a destructive action; onConfirm runs only on the confirm button.
// The text is HTML, so it must not contain unescaped API data
function confirmDialog({
  title,
  text,
  confirmButton,
  cancelButton,
  confirmButtonClass,
  cancelButtonClass,
  onConfirm,
}) {
  if (document.querySelector(".confirmation-modal") !== null) {
    return;
  }

  const modal = document.createElement("div");
  modal.className = "confirmation-modal modal fade";
  modal.tabIndex = -1;
  modal.innerHTML = `<div class="modal-dialog">
      <div class="modal-content">
        <div class="modal-header">
          <h4 class="modal-title"></h4>
          <button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Close"></button>
        </div>
        <div class="modal-body"></div>
        <div class="modal-footer">
          <button type="button" class="btn confirm" data-bs-dismiss="modal"></button>
          <button type="button" class="btn cancel" data-bs-dismiss="modal"></button>
        </div>
      </div>
    </div>`;
  modal.querySelector(".modal-title").textContent = title;
  modal.querySelector(".modal-body").innerHTML = text;

  const confirm = modal.querySelector(".confirm");
  confirm.classList.add(confirmButtonClass);
  confirm.textContent = confirmButton;
  confirm.addEventListener("click", () => onConfirm());

  const cancel = modal.querySelector(".cancel");
  cancel.classList.add(cancelButtonClass);
  cancel.textContent = cancelButton;

  modal.addEventListener("hidden.bs.modal", () => modal.remove());
  document.body.append(modal);
  bootstrap.Modal.getOrCreateInstance(modal).show();
}

globalThis.utils = (function () {
  return {
    escapeHtml,
    unescapeHtml,
    padNumber,
    showAlert,
    datetime,
    datetimeRelative,
    disableAll,
    enableAll,
    validateIPv4CIDR,
    validateIPv4,
    validateIPv6CIDR,
    validateIPv6,
    validateIPv6Brackets,
    validatePort,
    validateIPv4WithPort,
    validateIPv6WithPort,
    createGroupSelect,
    stateSaveCallback,
    stateLoadCallback,
    validateMAC,
    validateClientPattern,
    validateHostname,
    addFromQueryLog,
    toPercent,
    colorBar,
    checkMessages,
    doLogout,
    renderTimestamp,
    renderTimespan,
    changeTableButtonStates,
    getCSSval,
    parseQueryString,
    hexEncode,
    hexDecode,
    listsAlert,
    loadingOverlay,
    setTimer,
    setInter,
    toggleBoxCollapse,
    base64ToString,
    confirmDialog,
  };
})();
