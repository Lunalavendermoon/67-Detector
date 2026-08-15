/*
 * 67 Detector — Content Script
 *
 * Runs inside each supported webpage.
 *
 * Responsibilities:
 *
 * 1. Highlight supported appearances of 67 without rewriting webpage text.
 * 2. Detect text present when the page first loads.
 * 3. Detect text added later by dynamic webpages.
 * 4. Track the match count independently for this tab.
 * 5. Respect the user's global enable/disable preference.
 * 6. Respect the user's list of disabled websites.
 * 7. Respond to status, toggle, site-disable, and rescan requests from the extension popup.
 */

(() => {
  if (globalThis.__SIXTY_SEVEN_DETECTOR_LOADED__) {
    return;
  }

  globalThis.__SIXTY_SEVEN_DETECTOR_LOADED__ = true;


  /*
   * Legacy class used only to clean up <mark> elements created by older
   * versions of 67 Detector. The current renderer does not modify the DOM.
   */
  const HIGHLIGHT_CLASS = "sixty-seven-highlight";

  /*
   * Name used by the CSS Custom Highlight API.
   *
   * Matches are represented as Range objects registered with CSS.highlights,
   * so the webpage keeps ownership of its original text nodes.
   */
  const HIGHLIGHT_NAME = "sixty-seven-detector";

  /*
   * The active collection of highlight ranges. Re-created whenever all
   * highlights are cleared.
   */
  let textHighlights = null;

  /*
   * Tracks which Range objects belong to each text node so a dynamic webpage
   * can update one text node without forcing us to rewrite or replace it.
   */
  const rangesByTextNode = new WeakMap();

  const DETECTION_PATTERN = /67|6-7|6\/7|6\.7|6\+7|6\^7|6 7|6_7|6:7|6\\7|6,7|6%7|six seven|six-seven|sixseven|sixty seven|sixty-seven|sixtyseven|六七|六 七|june 7/gi;

  const STORAGE_KEYS = {
    GLOBAL_ENABLED: "isDetectionEnabled",
    DISABLED_SITES: "disabledSites"
  };

  /*
  * Messages exchanged with the popup and background service worker.
  */
  const MESSAGE_TYPES = {
    GET_STATUS: "GET_STATUS",
    SET_ENABLED: "SET_ENABLED",
    SET_SITE_DISABLED: "SET_SITE_DISABLED",
    RESCAN_PAGE: "RESCAN_PAGE",

    /*
    * Sent to background.js whenever new matches are found.
    */
    ADD_LIFETIME_MATCHES: "ADD_LIFETIME_MATCHES"
  };

  /*
  * Saved global preference.
  */
  let isGloballyEnabled = true;

  /*
  * Hostnames where the extension should not run.
  */
  let disabledSites = new Set();

  /*
  * Whether detection is effectively active on this particular page.
  *
  * Detection is active only when:
  *
  * - The global setting is enabled
  * - The current hostname is not disabled
  */
  let isDetectionActive = false;

  /*
  * Number of active detection ranges currently present in this tab.
  */
  let currentPageMatchCount = 0;

  /*
  * Highest number of simultaneous matches encountered during this page visit.
  */
  let highestRecordedPageMatchCount = 0;

  /*
  * Reference to the observer used for dynamically added content.
  */
  let dynamicContentObserver = null;

  /*
  * Prevents popup requests from returning incomplete state before saved
  * settings have finished loading.
  */
  let initializationComplete = false;

  /*
  * Elements whose text should not be modified.
  */
  const EXCLUDED_TAGS = new Set([
    "SCRIPT",
    "STYLE",
    "NOSCRIPT",
    "TEXTAREA",
    "INPUT",
    "SELECT",
    "OPTION"
  ]);

  /*
  * Returns the hostname used for per-site settings.
  * Local file pages and some special URLs do not have a hostname.
  */
  function getCurrentHostname() {
    return window.location.hostname.toLowerCase();
  }

  /*
  * Returns whether the current page supports a per-site preference.
  * Limited to normal HTTP and HTTPS websites.
  */
  function canDisableCurrentSite() {
    const protocolIsSupported =
      window.location.protocol === "http:" ||
      window.location.protocol === "https:";

    return protocolIsSupported && Boolean(getCurrentHostname());
  }

  /*
  * Returns whether the current hostname appears in the disabled-sites set.
  */
  function isCurrentSiteDisabled() {
    const hostname = getCurrentHostname();

    if (!hostname) {
      return false;
    }

    return disabledSites.has(hostname);
  }

  /*
  * Calculates whether detection should currently be running.
  */
  function shouldDetectionBeActive() {
    return isGloballyEnabled && !isCurrentSiteDisabled();
  }

  /*
  * Returns true when an element and its descendants should not be scanned.
  */
  function shouldSkipElement(element) {
    if (!(element instanceof Element)) {
      return false;
    }

    if (EXCLUDED_TAGS.has(element.tagName)) {
      return true;
    }

    if (element.classList.contains(HIGHLIGHT_CLASS)) {
      return true;
    }

    if (element.closest(`.${HIGHLIGHT_CLASS}`)) {
      return true;
    }

    if (element.isContentEditable) {
      return true;
    }

    if (element.closest("[contenteditable='true']")) {
      return true;
    }

    return false;
  }

  /*
  * Returns whether a particular text node contains at least one
  * supported 67 variation and is safe to modify.
  */
  function shouldProcessTextNode(textNode) {
    if (!isDetectionActive) {
      return false;
    }

    const text = textNode?.nodeValue;

    if (!text) {
      return false;
    }

    /*
    * Because DETECTION_PATTERN uses the global "g" flag, test() changes
    * regex.lastIndex after a successful match. Reset it before every
    * independent test so nodes are checked consistently.
    */
    DETECTION_PATTERN.lastIndex = 0;

    if (!DETECTION_PATTERN.test(text)) {
      return false;
    }

    const parent = textNode.parentElement;

    if (!parent) {
      return false;
    }

    return !shouldSkipElement(parent);
  }
  /*
  * Counts all supported 67 variations inside a string.
  */
  function countMatchesInText(text) {
    if (!text) {
      return 0;
    }

    DETECTION_PATTERN.lastIndex = 0;

    const matches = text.match(DETECTION_PATTERN);

    return matches ? matches.length : 0;
  }

  /*
  * Reports new detections to background.js.
  *
  * This function should be called only for:
  *
  * - Matches found during the initial page load
  * - Matches introduced later through dynamic content
  */
  async function recordLifetimeMatches(numberOfMatches) {
    if (numberOfMatches <= 0) {
      return;
    }

    try {
      const response = await chrome.runtime.sendMessage({
        type: MESSAGE_TYPES.ADD_LIFETIME_MATCHES,
        numberOfMatches
      });

      if (!response?.success) {
        throw new Error(
          response?.error ??
          "The background worker returned an invalid response."
        );
      }
    } catch (error) {
      if ( error instanceof Error && error.message.includes("Extension context invalidated")) {
        return;
      }
      console.error(
        "67 Detector could not record lifetime matches:",
        error
      );
    }
  }

  /*
  * Returns whether this browser supports the CSS Custom Highlight API.
  */
  function supportsCustomHighlights() {
    return Boolean(
      globalThis.CSS?.highlights &&
      typeof globalThis.Highlight === "function"
    );
  }

  /*
  * Ensures named CSS highlight collection exists.
  */
  function ensureHighlightCollection() {
    if (!supportsCustomHighlights()) {
      return null;
    }

    if (!textHighlights) {
      textHighlights = new Highlight();
      CSS.highlights.set(HIGHLIGHT_NAME, textHighlights);
    }

    return textHighlights;
  }

  /*
  * Removes all registered ranges belonging to one text node.
  *
  * This is used before rescanning a text node whose contents changed. The
  * underlying webpage node is never removed, split, wrapped, or replaced.
  */
  function clearHighlightsForTextNode(textNode) {
    const nodeRanges = rangesByTextNode.get(textNode);

    if (!nodeRanges) {
      return;
    }

    if (textHighlights) {
      for (const range of nodeRanges) {
        textHighlights.delete(range);
      }
    }

    rangesByTextNode.delete(textNode);
  }

  /*
  * Finds every supported match inside one text node and registers a Range for
  * each one with the CSS Custom Highlight API.
  * Returns the number of highlight ranges created.
  */
  function highlightTextNode(textNode) {
    const text = textNode.nodeValue;
    const highlightCollection = ensureHighlightCollection();

    if (!text || !highlightCollection) {
      return 0;
    }

    clearHighlightsForTextNode(textNode);

    DETECTION_PATTERN.lastIndex = 0;

    const nodeRanges = [];
    let match;

    while ((match = DETECTION_PATTERN.exec(text)) !== null) {
      const matchedText = match[0];
      const matchStart = match.index;
      const matchEnd = matchStart + matchedText.length;

      const range = new Range();
      range.setStart(textNode, matchStart);
      range.setEnd(textNode, matchEnd);

      highlightCollection.add(range);
      nodeRanges.push(range);

      if (matchedText.length === 0) {
        DETECTION_PATTERN.lastIndex += 1;
      }
    }

    if (nodeRanges.length > 0) {
      rangesByTextNode.set(textNode, nodeRanges);
    }

    return nodeRanges.length;
  }

  /*
  * Scans one supplied node and all searchable text inside it.
  *
  * The scan creates CSS highlight ranges only; it never rewrites page markup.
  */
  function scanNode(root) {
    if (!isDetectionActive || !root) {
      return 0;
    }

    if (root.nodeType === Node.TEXT_NODE) {
      /*
      * If this is a previously scanned node that changed and no longer matches,
      * make sure its old ranges are removed.
      */
      if (!shouldProcessTextNode(root)) {
        clearHighlightsForTextNode(root);
        return 0;
      }

      return highlightTextNode(root);
    }

    if (
      root.nodeType !== Node.ELEMENT_NODE &&
      root.nodeType !== Node.DOCUMENT_FRAGMENT_NODE
    ) {
      return 0;
    }

    if (root instanceof Element && shouldSkipElement(root)) {
      return 0;
    }

    const walker = document.createTreeWalker(
      root,
      NodeFilter.SHOW_TEXT,
      {
        acceptNode(textNode) {
          return shouldProcessTextNode(textNode)
            ? NodeFilter.FILTER_ACCEPT
            : NodeFilter.FILTER_REJECT;
        }
      }
    );

    let matchesFound = 0;
    let currentNode;

    while ((currentNode = walker.nextNode())) {
      matchesFound += highlightTextNode(currentNode);
    }

    return matchesFound;
  }

  /*
  * Removes highlight ranges associated with a removed DOM subtree.
  *
  * Ranges themselves do not alter the DOM, but removing them from our
  * collection keeps current-page counts accurate after dynamic UI changes.
  */
  function clearHighlightsInSubtree(root) {
    if (!root) {
      return;
    }

    if (root.nodeType === Node.TEXT_NODE) {
      clearHighlightsForTextNode(root);
      return;
    }

    if (
      root.nodeType !== Node.ELEMENT_NODE &&
      root.nodeType !== Node.DOCUMENT_FRAGMENT_NODE
    ) {
      return;
    }

    const walker = document.createTreeWalker(
      root,
      NodeFilter.SHOW_TEXT
    );

    let currentNode;

    while ((currentNode = walker.nextNode())) {
      clearHighlightsForTextNode(currentNode);
    }
  }

  /*
  * Clears every current CSS highlight without changing webpage text.
  *
  * The legacy <mark> cleanup remains temporarily so a page upgraded from an
  * older content script can be restored before the new renderer takes over.
  */
  function removeAllHighlights() {
    if (supportsCustomHighlights()) {
      CSS.highlights.delete(HIGHLIGHT_NAME);
    }

    textHighlights = null;

    const legacyHighlights = Array.from(
      document.querySelectorAll(`.${HIGHLIGHT_CLASS}`)
    );

    for (const highlight of legacyHighlights) {
      if (!highlight.isConnected) {
        continue;
      }

      const parent = highlight.parentNode;

      if (!parent) {
        continue;
      }

      parent.replaceChild(
        document.createTextNode(highlight.textContent ?? ""),
        highlight
      );

      parent.normalize();
    }
  }

  function stopDynamicContentObserver() {
    if (!dynamicContentObserver) {
      return;
    }

    dynamicContentObserver.disconnect();
    dynamicContentObserver = null;
  }

  /*
  * Recalculates the number of highlights that currently exist on the page.
  */
  function reconcilePageMatchCount() {
    if (!isDetectionActive) {
      return;
    }

    const actualMatchCount = textHighlights?.size ?? 0;

    currentPageMatchCount = actualMatchCount;

    /*
    * Only record the amount by which this page has exceeded its previous
    * highest match count.
    */
    if (actualMatchCount > highestRecordedPageMatchCount) {
      const genuinelyNewMatches =
        actualMatchCount - highestRecordedPageMatchCount;

      highestRecordedPageMatchCount = actualMatchCount;

      recordLifetimeMatches(genuinelyNewMatches);
    }
  }

  /*
  * Timer used to combine many rapid webpage mutations into one count update.
  */
  let reconciliationTimer = null;

  /*
  * Schedules a page-count reconciliation after dynamic content settles.
  */
  function schedulePageCountReconciliation() {
    if (reconciliationTimer !== null) {
      clearTimeout(reconciliationTimer);
    }

    reconciliationTimer = window.setTimeout(() => {
      reconciliationTimer = null;
      reconcilePageMatchCount();
    }, 150);
  }

  /*
  * Begins watching for webpage DOM changes.
  *
  * The observer remains alive even while detection is disabled.
  *
  * When disabled, it performs no scanning. Keeping it alive is useful
  * for highly dynamic single-page applications.
  */
  function startDynamicContentObserver() {
    if (
      !isDetectionActive ||
      !document.body ||
      dynamicContentObserver
    ) {
      return;
    }

    dynamicContentObserver = new MutationObserver(
      (mutationRecords) => {
        for (const mutation of mutationRecords) {
          /*
          * If a text node changes, scan only that node rather than rescanning
          * the entire page. This avoids overwriting any other text nodes that
          * may have been modified by the webpage.
          */
          if (
            mutation.type === "characterData" &&
            mutation.target.nodeType === Node.TEXT_NODE
          ) {
            scanNode(mutation.target);
            continue;
          }

          if (mutation.type !== "childList") {
            continue;
          }

          /*
          * Remove ranges that belonged to content the webpage discarded.
          */
          for (const removedNode of mutation.removedNodes) {
            clearHighlightsInSubtree(removedNode);
          }

          /*
          * Scan only newly inserted content rather than rescanning the entire
          * page for every DOM update.
          */
          for (const addedNode of mutation.addedNodes) {
            scanNode(addedNode);
          }
        }

        schedulePageCountReconciliation();
      }
    );

    dynamicContentObserver.observe(document.body, {
      childList: true,
      characterData: true,
      subtree: true
    });
  }
  /*
  * Activates detection on the current page.
  *
  * Because highlights are removed completely while disabled,
  * enabling detection performs a clean scan of the current DOM.
  */
  function activateDetection() {
    if (isDetectionActive) {
      return currentPageMatchCount;
    }

    isDetectionActive = true;

    currentPageMatchCount =
      scanNode(document.body);

    startDynamicContentObserver();

    return currentPageMatchCount;
  }
  /*
  * Deactivates detection on the current page.
  *
  * Detection is fully stopped and all extension-created highlights
  * are removed from the page.
  */
  function deactivateDetection() {
    isDetectionActive = false;

    stopDynamicContentObserver();
    removeAllHighlights();

    currentPageMatchCount = 0;

    return 0;
  }

  /*
  * Applies the combination of global and per-site settings.
  * Called whenever either setting changes.
  */
  function applyEffectiveDetectionState() {
    return shouldDetectionBeActive()
      ? activateDetection()
      : deactivateDetection();
  }

  /*
  * Removes and rebuilds all highlights on the current page.
  */
  function rescanPage() {
    if (!isDetectionActive) {
      return 0;
    }

    stopDynamicContentObserver();
    removeAllHighlights();

    currentPageMatchCount = scanNode(document.body);

    startDynamicContentObserver();
    reconcilePageMatchCount();

    return currentPageMatchCount;
  }
  /*
  * Creates the status object returned to popup.js.
  */
  function createStatusResponse() {
    return {
      success: true,
      isGloballyEnabled,
      isSiteDisabled: isCurrentSiteDisabled(),
      isActive: isDetectionActive,
      canDisableSite: canDisableCurrentSite(),
      hostname: getCurrentHostname(),
      matchCount: currentPageMatchCount
    };
  }

  /*
  * Saves the global enabled preference.
  *
  * If saving fails, the previous value is restored.
  */
  async function saveGlobalEnabledState(requestedState) {
    const previousState = isGloballyEnabled;

    isGloballyEnabled = requestedState;
    applyEffectiveDetectionState();

    try {
      await chrome.storage.local.set({
        [STORAGE_KEYS.GLOBAL_ENABLED]: requestedState
      });
    } catch (error) {
      isGloballyEnabled = previousState;
      applyEffectiveDetectionState();

      throw error;
    }
  }

  /*
  * Adds or removes the current hostname from the disabled-sites list.
  *
  * If saving fails, the previous list is restored.
  */
  async function saveCurrentSiteDisabledState(shouldDisable) {
    if (!canDisableCurrentSite()) {
      throw new Error(
        "This page does not support per-site settings."
      );
    }

    const hostname = getCurrentHostname();
    const previousDisabledSites = new Set(disabledSites);

    if (shouldDisable) {
      disabledSites.add(hostname);
    } else {
      disabledSites.delete(hostname);
    }

    applyEffectiveDetectionState();

    try {
      await chrome.storage.local.set({
        [STORAGE_KEYS.DISABLED_SITES]: [...disabledSites]
      });
    } catch (error) {
      disabledSites = previousDisabledSites;
      applyEffectiveDetectionState();

      throw error;
    }
  }

  /*
  * Responds to messages from popup.js.
  */
  chrome.runtime.onMessage.addListener(
    (message, sender, sendResponse) => {
      if (!message?.type) {
        return;
      }

      if (!initializationComplete) {
        sendResponse({
          success: false,
          error: "67 Detector is still initializing."
        });

        return;
      }

      if (message.type === MESSAGE_TYPES.GET_STATUS) {
        sendResponse(createStatusResponse());
        return;
      }

      if (message.type === MESSAGE_TYPES.SET_ENABLED) {
        saveGlobalEnabledState(
          Boolean(message.isEnabled)
        )
          .then(() => {
            sendResponse(createStatusResponse());
          })
          .catch((error) => {
            console.error(
              "67 Detector could not save its global setting:",
              error
            );

            sendResponse({
              success: false,
              error: "The global setting could not be saved."
            });
          });

        return true;
      }

      if (
        message.type === MESSAGE_TYPES.SET_SITE_DISABLED
      ) {
        saveCurrentSiteDisabledState(
          Boolean(message.isSiteDisabled)
        )
          .then(() => {
            sendResponse(createStatusResponse());
          })
          .catch((error) => {
            console.error(
              "67 Detector could not save its site setting:",
              error
            );

            sendResponse({
              success: false,
              error: "The site setting could not be saved."
            });
          });

        return true;
      }

      if (message.type === MESSAGE_TYPES.RESCAN_PAGE) {
        rescanPage();
        sendResponse(createStatusResponse());
      }
    }
  );

  /*
  * Reacts when settings are changed from another tab.
  * This ensures all open pages update without requiring a refresh.
  */
  chrome.storage.onChanged.addListener(
    (changes, storageAreaName) => {
      if (storageAreaName !== "local") {
        return;
      }

      if (changes[STORAGE_KEYS.GLOBAL_ENABLED]) {
        isGloballyEnabled = Boolean(
          changes[STORAGE_KEYS.GLOBAL_ENABLED].newValue
        );
      }

      if (changes[STORAGE_KEYS.DISABLED_SITES]) {
        const newDisabledSites =
          changes[STORAGE_KEYS.DISABLED_SITES].newValue;

        disabledSites = new Set(
          Array.isArray(newDisabledSites)
            ? newDisabledSites
            : []
        );
      }

      applyEffectiveDetectionState();
    }
  );

  /*
  * Loads saved settings and starts the detector.
  */
  async function initializeDetector() {
    try {
      const storedSettings =
        await chrome.storage.local.get([
          STORAGE_KEYS.GLOBAL_ENABLED,
          STORAGE_KEYS.DISABLED_SITES
        ]);

      isGloballyEnabled =
        storedSettings[STORAGE_KEYS.GLOBAL_ENABLED] ??
        true;

      const storedDisabledSites =
        storedSettings[STORAGE_KEYS.DISABLED_SITES];

      disabledSites = new Set(
        Array.isArray(storedDisabledSites)
          ? storedDisabledSites
          : []
      );
    } catch (error) {
      /*
      * Fall back to enabled with no disabled sites if storage cannot be read.
      */
      console.error(
        "67 Detector could not load its saved settings:",
        error
      );

      isGloballyEnabled = true;
      disabledSites = new Set();
    }

    /*
    * Remove any highlights left behind by an older content-script instance.
    */
    removeAllHighlights();
    applyEffectiveDetectionState();

    highestRecordedPageMatchCount = currentPageMatchCount;
    recordLifetimeMatches(currentPageMatchCount);

    initializationComplete = true;
  }

    initializeDetector();
})();