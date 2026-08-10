/*
 * 67 Detector — Background Service Worker
 *
 * Responsibilities:
 *
 * 1. Maintain the user's lifetime detection count.
 * 2. Initialize the active tab when Chrome starts.
 * 3. Initialize restored tabs only when the user switches to them.
 *
 * Normal newly loaded webpages are still handled by the
 * manifest's content_scripts configuration.
 */

const STORAGE_KEYS = {
  LIFETIME_MATCH_COUNT: "lifetimeMatchCount"
};

const MESSAGE_TYPES = {
  ADD_LIFETIME_MATCHES: "ADD_LIFETIME_MATCHES",
  GET_STATUS: "GET_STATUS"
};

/*
 * Stores queued lifetime-count updates.
 *
 * Promise chaining ensures one update finishes before the next begins.
 * This prevents multiple tabs from overwriting one another's changes.
 */
let lifetimeUpdateQueue = Promise.resolve();


/* -------------------------------------------------------------------------- */
/* Lifetime detection count                                                   */
/* -------------------------------------------------------------------------- */

/*
 * Adds newly detected matches to the saved lifetime total.
 *
 * Returns the updated lifetime total.
 */
async function addLifetimeMatches(numberOfMatches) {
  const safeMatchCount =
    Math.floor(Number(numberOfMatches));

  /*
   * Ignore invalid or non-positive values.
   */
  if (
    !Number.isFinite(safeMatchCount) ||
    safeMatchCount <= 0
  ) {
    const storedData =
      await chrome.storage.local.get(
        STORAGE_KEYS.LIFETIME_MATCH_COUNT
      );

    return (
      storedData[
        STORAGE_KEYS.LIFETIME_MATCH_COUNT
      ] ?? 0
    );
  }

  const storedData =
    await chrome.storage.local.get(
      STORAGE_KEYS.LIFETIME_MATCH_COUNT
    );

  const currentLifetimeCount =
    storedData[
      STORAGE_KEYS.LIFETIME_MATCH_COUNT
    ] ?? 0;

  const updatedLifetimeCount =
    currentLifetimeCount + safeMatchCount;

  await chrome.storage.local.set({
    [STORAGE_KEYS.LIFETIME_MATCH_COUNT]:
      updatedLifetimeCount
  });

  return updatedLifetimeCount;
}


/* -------------------------------------------------------------------------- */
/* Content-script initialization                                              */
/* -------------------------------------------------------------------------- */

/*
 * Makes sure 67 Detector is running on a specific tab.
 *
 * First, we ask the tab for its current detector status.
 *
 * If it responds, content.js is already running and we do nothing.
 *
 * If there is no response, the tab may be a restored tab that existed
 * before the extension was initialized. In that case, inject the
 * extension manually.
 */
async function ensureDetectorIsRunning(tabId) {
  if (!tabId) {
    return;
  }

  /*
   * Check whether content.js is already present.
   */
  try {
    await chrome.tabs.sendMessage(tabId, {
      type: MESSAGE_TYPES.GET_STATUS
    });

    /*
     * A response means the detector is already running.
     * Do not inject a second copy.
     */
    return;
  } catch {
    /*
     * No receiver exists, so we'll try to inject the detector.
     */
  }

  try {
    /*
     * Add the extension's highlight styling.
     */
    await chrome.scripting.insertCSS({
      target: {
        tabId
      },
      files: ["styles.css"]
    });

    /*
     * Start the detector itself.
     */
    await chrome.scripting.executeScript({
      target: {
        tabId
      },
      files: ["content.js"]
    });
  } catch {
    /*
     * Some pages cannot be accessed by Chrome extensions.
     *
     * Examples include:
     * - chrome:// pages
     * - the Chrome Web Store
     * - other protected browser pages
     *
     * This is expected, so we silently ignore these failures.
     */
  }
}


/*
 * Initializes only the tab the user is currently viewing.
 *
 * This is intentionally different from querying every open tab.
 * Background restored tabs should not count toward lifetime detections
 * until the user actually visits them.
 */
async function initializeActiveTab() {
  try {
    const tabs = await chrome.tabs.query({
      active: true,
      lastFocusedWindow: true
    });

    const activeTab = tabs[0];

    if (!activeTab?.id) {
      return;
    }

    await ensureDetectorIsRunning(activeTab.id);
  } catch (error) {
    console.error(
      "67 Detector could not initialize the active tab:",
      error
    );
  }
}


/*
 * When Chrome starts, initialize ONLY the currently active tab.
 *
 * We deliberately do not scan every restored tab.
 */
chrome.runtime.onStartup.addListener(() => {
  initializeActiveTab();
});


/*
 * During development, reloading/updating the extension can happen while
 * webpages are already open.
 *
 * Initialize only the currently visible tab in that situation as well.
 */
chrome.runtime.onInstalled.addListener(() => {
  initializeActiveTab();
});


/*
 * When the user switches tabs, check whether that tab has the detector.
 *
 * A newly opened page normally already has content.js because of the
 * manifest's content_scripts entry.
 *
 * A restored tab may not, so this catches it the first time the user
 * actually visits it.
 */
chrome.tabs.onActivated.addListener(
  (activeInfo) => {
    ensureDetectorIsRunning(
      activeInfo.tabId
    );
  }
);


/* -------------------------------------------------------------------------- */
/* Extension messages                                                         */
/* -------------------------------------------------------------------------- */

/*
 * Receives extension messages.
 */
chrome.runtime.onMessage.addListener(
  (message, sender, sendResponse) => {
    if (
      message?.type !==
      MESSAGE_TYPES.ADD_LIFETIME_MATCHES
    ) {
      return;
    }

    /*
     * Queue this update behind any lifetime-count update
     * already in progress.
     */
    lifetimeUpdateQueue =
      lifetimeUpdateQueue
        .then(() => {
          return addLifetimeMatches(
            message.numberOfMatches
          );
        })
        .then((updatedLifetimeCount) => {
          sendResponse({
            success: true,
            lifetimeMatchCount:
              updatedLifetimeCount
          });
        })
        .catch((error) => {
          console.error(
            "67 Detector could not update its lifetime count:",
            error
          );

          sendResponse({
            success: false,
            error:
              "The lifetime count could not be updated."
          });
        });

    /*
     * Keep the message channel open while the asynchronous
     * storage operation finishes.
     */
    return true;
  }
);