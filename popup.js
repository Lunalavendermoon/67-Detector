/*
 * 67 Detector — Popup Script
 *
 * Controls the toolbar popup.
 *
 * Responsibilities:
 *
 * 1. Read the active tab's detector status.
 * 2. Display its match count.
 * 3. Control the global enable/disable setting.
 * 4. Disable or re-enable detection on the current hostname.
 * 5. Request a complete page rescan.
 * 6. Handle unsupported pages without creating unnecessary errors.
 */

const MESSAGE_TYPES = {
  GET_STATUS: "GET_STATUS",
  SET_ENABLED: "SET_ENABLED",
  SET_SITE_DISABLED: "SET_SITE_DISABLED",
  RESCAN_PAGE: "RESCAN_PAGE"
};

/*
 * Values read directly from chrome.storage.local.
 */
const STORAGE_KEYS = {
  LIFETIME_MATCH_COUNT: "lifetimeMatchCount"
};

/*
 * Popup interface elements.
 */
const matchCountElement =
  document.querySelector("#match-count");

const matchCountLabelElement =
  document.querySelector("#match-count-label");

const statusTextElement =
  document.querySelector("#status-text");

const messageTextElement =
  document.querySelector("#message-text");

const rescanButton =
  document.querySelector("#rescan-button");

const siteToggleButton =
  document.querySelector("#site-toggle-button");

const enabledToggle =
  document.querySelector("#enabled-toggle");

const lifetimeMatchCountElement =
  document.querySelector("#lifetime-match-count");

/*
 * Most recently received status from content.js.
 *
 * This lets button handlers determine which state they should request.
 */
let currentStatus = null;

/*
 * Prevents controls from reacting before initial status loading finishes.
 */
let popupInitializationComplete = false;

/*
 * Returns the active tab in the current Chrome window.
 */
async function getActiveTab() {
  const tabs = await chrome.tabs.query({
    active: true,
    currentWindow: true
  });

  return tabs[0] ?? null;
}

/*
 * Sends a message to content.js in the active tab.
 */
async function sendMessageToActiveTab(message) {
  const activeTab = await getActiveTab();

  if (!activeTab?.id) {
    throw new Error("No active browser tab was found.");
  }

  return chrome.tabs.sendMessage(
    activeTab.id,
    message
  );
}

/*
 * Displays the number of matches currently highlighted on this page.
 */
function displayMatchCount(matchCount) {
  matchCountElement.textContent =
    matchCount.toLocaleString();

  matchCountLabelElement.textContent =
    matchCount === 1
      ? "match on this page"
      : "matches on this page";
}

/*
 * Displays the user's saved lifetime detection total.
 */
function displayLifetimeMatchCount(
  lifetimeMatchCount
) {
  lifetimeMatchCountElement.textContent =
    lifetimeMatchCount.toLocaleString();
}

/*
 * Reads the persistent lifetime count from extension storage.
 *
 * The lifetime count is extension-wide rather than tied to the active tab,
 * so the popup can read it directly from chrome.storage.local.
 */
async function loadLifetimeMatchCount() {
  const storedData = await chrome.storage.local.get(
    STORAGE_KEYS.LIFETIME_MATCH_COUNT
  );

  const lifetimeMatchCount =
    storedData[STORAGE_KEYS.LIFETIME_MATCH_COUNT] ??
    0;

  displayLifetimeMatchCount(
    lifetimeMatchCount
  );
}

/*
 * Returns a readable display version of the current hostname.
 */
function getHostnameLabel(status) {
  return status.hostname || "this site";
}

/*
 * Updates the full popup interface from a status response.
 */
function displayDetectorStatus(status) {
  currentStatus = status;

  enabledToggle.checked = status.isGloballyEnabled;
  displayMatchCount(status.matchCount);

  /*
   * Explain why detection is or is not active.
   */
  if (!status.isGloballyEnabled) {
    statusTextElement.textContent =
      "Detection is turned off";
  } else if (status.isSiteDisabled) {
    statusTextElement.textContent =
      `Disabled on ${getHostnameLabel(status)}`;
  } else {
    statusTextElement.textContent =
      "Active on this page";
  }

  /*
   * Rescanning is useful only while detection is actively running.
   */
  rescanButton.disabled = !status.isActive;

  /*
   * Configure the per-site button.
   */
  siteToggleButton.disabled =
    !status.canDisableSite;

  if (!status.canDisableSite) {
    siteToggleButton.textContent =
      "Site setting unavailable";
  } else if (status.isSiteDisabled) {
    siteToggleButton.textContent =
      `Enable on ${getHostnameLabel(status)}`;
  } else {
    siteToggleButton.textContent =
      `Disable on ${getHostnameLabel(status)}`;
  }
}

/*
 * Displays a neutral message.
 */
function showMessage(message) {
  messageTextElement.textContent = message;

  messageTextElement.classList.remove(
    "popup__message--error"
  );
}

/*
 * Displays an error message.
 */
function showError(message) {
  messageTextElement.textContent = message;

  messageTextElement.classList.add(
    "popup__message--error"
  );
}

/*
 * Temporarily locks all controls during an update.
 */
function setControlsBusy(isBusy) {
  enabledToggle.disabled = isBusy;

  if (isBusy) {
    rescanButton.disabled = true;
    siteToggleButton.disabled = true;
    return;
  }

  /*
   * Restore state-specific button availability after the operation.
   */
  if (currentStatus) {
    displayDetectorStatus(currentStatus);
  }
}

/*
 * Loads current status when the popup opens.
 */
async function loadCurrentStatus() {
  try {
    const response = await sendMessageToActiveTab({
      type: MESSAGE_TYPES.GET_STATUS
    });

    if (!response?.success) {
      throw new Error(
        response?.error ??
        "The page did not return a valid response."
      );
    }

    displayDetectorStatus(response);
    showMessage("");
  } catch (error) {
    currentStatus = null;

    matchCountElement.textContent = "—";
    statusTextElement.textContent =
      "Unavailable on this page";

    enabledToggle.disabled = true;
    rescanButton.disabled = true;
    siteToggleButton.disabled = true;

    siteToggleButton.textContent =
      "Site setting unavailable";

    showError(
      "Try refreshing the page. Chrome internal pages are not supported."
    );

    /*
     * This is usually an expected restricted-page condition, so it is
     * informational rather than a Chrome extension error.
     */
    console.info(
      "67 Detector is unavailable on this tab:",
      error.message
    );
  } finally {
    popupInitializationComplete = true;
  }
}

/*
 * Handles the global enable/disable switch.
 */
async function handleEnabledToggleChange() {
  if (!popupInitializationComplete) {
    return;
  }

  const requestedState = enabledToggle.checked;

  setControlsBusy(true);

  showMessage(
    requestedState
      ? "Turning detection on…"
      : "Turning detection off…"
  );

  try {
    const response = await sendMessageToActiveTab({
      type: MESSAGE_TYPES.SET_ENABLED,
      isEnabled: requestedState
    });

    if (!response?.success) {
      throw new Error(
        response?.error ??
        "The setting could not be changed."
      );
    }

    displayDetectorStatus(response);

    showMessage(
      response.isGloballyEnabled
        ? "Detection enabled."
        : "Detection disabled."
    );
  } catch (error) {
    enabledToggle.checked = !requestedState;

    showError(
      "The global setting could not be changed."
    );

    console.error(
      "67 Detector global setting failed:",
      error
    );
  } finally {
    setControlsBusy(false);
  }
}

/*
 * Handles the per-site disable or enable button.
 */
async function handleSiteToggleButtonClick() {
  if (!currentStatus?.canDisableSite) {
    return;
  }

  const requestedDisabledState =
    !currentStatus.isSiteDisabled;

  setControlsBusy(true);

  showMessage(
    requestedDisabledState
      ? `Disabling on ${getHostnameLabel(currentStatus)}…`
      : `Enabling on ${getHostnameLabel(currentStatus)}…`
  );

  try {
    const response = await sendMessageToActiveTab({
      type: MESSAGE_TYPES.SET_SITE_DISABLED,
      isSiteDisabled: requestedDisabledState
    });

    if (!response?.success) {
      throw new Error(
        response?.error ??
        "The site setting could not be changed."
      );
    }

    displayDetectorStatus(response);

    showMessage(
      response.isSiteDisabled
        ? `Disabled on ${getHostnameLabel(response)}.`
        : `Enabled on ${getHostnameLabel(response)}.`
    );
  } catch (error) {
    showError(
      "The site setting could not be changed."
    );

    console.error(
      "67 Detector site setting failed:",
      error
    );
  } finally {
    setControlsBusy(false);
  }
}

/*
 * Handles manual rescanning.
 */
async function handleRescanButtonClick() {
  if (!currentStatus?.isActive) {
    return;
  }

  setControlsBusy(true);
  rescanButton.textContent = "Rescanning…";
  showMessage("");

  try {
    const response = await sendMessageToActiveTab({
      type: MESSAGE_TYPES.RESCAN_PAGE
    });

    if (!response?.success) {
      throw new Error(
        response?.error ??
        "The page could not be rescanned."
      );
    }

    displayDetectorStatus(response);
    showMessage("Page rescanned.");
  } catch (error) {
    showError("The page could not be rescanned.");

    console.error(
      "67 Detector rescan failed:",
      error
    );
  } finally {
    rescanButton.textContent = "Rescan page";
    setControlsBusy(false);
  }
}

/*
 * Connect controls to their handlers.
 */
enabledToggle.addEventListener(
  "change",
  handleEnabledToggleChange
);

siteToggleButton.addEventListener(
  "click",
  handleSiteToggleButtonClick
);

rescanButton.addEventListener(
  "click",
  handleRescanButtonClick
);

/*
 * Updates the open popup when background.js changes the lifetime total.
 *
 * This allows the number to refresh immediately if dynamic content is
 * detected while the popup remains open.
 */
chrome.storage.onChanged.addListener(
  (changes, storageAreaName) => {
    if (storageAreaName !== "local") {
      return;
    }

    const lifetimeChange =
      changes[STORAGE_KEYS.LIFETIME_MATCH_COUNT];

    if (!lifetimeChange) {
      return;
    }

    displayLifetimeMatchCount(
      lifetimeChange.newValue ?? 0
    );
  }
);

/*
 * Load tab-specific status and extension-wide lifetime statistics together.
 */
Promise.all([
  loadCurrentStatus(),
  loadLifetimeMatchCount()
]).catch((error) => {
  console.error(
    "67 Detector could not initialize its popup:",
    error
  );
});