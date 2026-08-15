/*
 * 67 Detector — Content Script
 *
 * Runs inside each supported webpage.
 *
 * Responsibilities:
 *
 * 1. Highlight every occurrence of the consecutive characters "67".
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


  const HIGHLIGHT_CLASS = "sixty-seven-highlight";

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
    * Sent to background.js whenever genuinely new matches are found.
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
  * Number of highlights currently present in this tab.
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
  *
  * Examples:
  *
  * https://www.youtube.com/watch?v=... -> "www.youtube.com"
  * https://docs.google.com/document/... -> "docs.google.com"
  *
  * Local file pages and some special URLs do not have a hostname.
  */
  function getCurrentHostname() {
    return window.location.hostname.toLowerCase();
  }

  /*
  * Returns whether the current page supports a per-site preference.
  *
  * We limit this feature to normal HTTP and HTTPS websites.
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
      /*
      * Reloading or updating the extension invalidates content scripts
      * that were injected by the previous extension instance.
      *
      * Those scripts remain in already-open webpages until the page itself
      * is reloaded, so Chrome may reject extension API calls from them.
      */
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
  * Replaces one matching text node with ordinary text pieces and
  * highlighted <mark> elements.
  *
  * The original text of each match is preserved exactly.
  * Returns the number of highlights created.
  */
  function highlightTextNode(textNode) {
    const text = textNode.nodeValue;

    if (!text) {
      return 0;
    }

    DETECTION_PATTERN.lastIndex = 0;

    const fragment = document.createDocumentFragment();

    let currentIndex = 0;
    let numberOfMatches = 0;
    let match;

    /*
    * exec() gives both:
    * - The exact text that matched
    * - The index where the match begins
    */
    while ((match = DETECTION_PATTERN.exec(text)) !== null) {
      const matchedText = match[0];
      const matchIndex = match.index;

      if (matchIndex > currentIndex) {
        const textBeforeMatch = text.slice(
          currentIndex,
          matchIndex
        );

        fragment.appendChild(
          document.createTextNode(textBeforeMatch)
        );
      }

      /*
      * Highlight the exact wording that appeared on the webpage.
      */
      const highlight = document.createElement("mark");

      highlight.className = HIGHLIGHT_CLASS;
      highlight.textContent = matchedText;

      fragment.appendChild(highlight);

      numberOfMatches += 1;

      currentIndex = matchIndex + matchedText.length;
    }

    if (numberOfMatches === 0) {
      return 0;
    }

    if (currentIndex < text.length) {
      const remainingText = text.slice(currentIndex);

      fragment.appendChild(
        document.createTextNode(remainingText)
      );
    }

    textNode.replaceWith(fragment);

    return numberOfMatches;
  }

  /*
  * Scans one supplied node and all searchable text inside it.
  *
  * The root may be:
  *
  * - The full document body
  * - A newly added element
  * - A newly added text node
  * - A document fragment
  *
  * Returns the number of highlights created.
  */
  function scanNode(root) {
    if (!isDetectionActive || !root) {
      return 0;
    }

    if (root.nodeType === Node.TEXT_NODE) {
      if (!shouldProcessTextNode(root)) {
        return 0;
      }

      return highlightTextNode(root);
    }

    /*
    * Ignore nodes that cannot contain normal webpage text.
    */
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

    /*
    * Gather nodes before modifying them so TreeWalker traversal is not
    * disrupted by DOM changes.
    */
    const matchingNodes = [];
    let currentNode;

    while ((currentNode = walker.nextNode())) {
      matchingNodes.push(currentNode);
    }

    let matchesFound = 0;

    for (const textNode of matchingNodes) {
      matchesFound += highlightTextNode(textNode);
    }

    return matchesFound;
  }

  /*
  * Removes every highlight created by 67 Detector.
  *
  * Each <mark> is replaced with its original text so disabling the
  * extension leaves the webpage visually unchanged.
  */
  function removeAllHighlights() {
    const highlights = Array.from(
      document.querySelectorAll(
        `.${HIGHLIGHT_CLASS}`
      )
    );

    for (const highlight of highlights) {
      /*
      * The element may already have been removed by the webpage while
      * we were processing another highlight.
      */
      if (!highlight.isConnected) {
        continue;
      }

      const parent = highlight.parentNode;

      if (!parent) {
        continue;
      }

      const textNode =
        document.createTextNode(
          highlight.textContent ?? ""
        );

      parent.replaceChild(
        textNode,
        highlight
      );

      /*
      * Merge neighboring text nodes created by removing <mark>s.
      */
      parent.normalize();
    }
  }

  /*
  * Stops observing newly inserted content.
  */
  function stopDynamicContentObserver() {
    if (!dynamicContentObserver) {
      return;
    }

    dynamicContentObserver.disconnect();
    dynamicContentObserver = null;
  }

  /*
  * Recalculates the number of highlights that currently exist on the page.
  *
  * This is more reliable than only adding newly inserted matches because
  * dynamic websites may also remove or replace existing content.
  */
  function reconcilePageMatchCount() {
    if (!isDetectionActive) {
      return;
    }

    const actualMatchCount = document.querySelectorAll(
      `.${HIGHLIGHT_CLASS}`
    ).length;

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
  * for highly dynamic single-page applications such as Discord.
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
          for (const addedNode of mutation.addedNodes) {
            if (
              addedNode instanceof Element &&
              addedNode.classList.contains(HIGHLIGHT_CLASS)
            ) {
              continue;
            }

            scanNode(addedNode);
          }
        }

        schedulePageCountReconciliation();
      }
    );

    dynamicContentObserver.observe(document.body, {
      childList: true,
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
  *
  * This central function is called whenever either setting changes.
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
  *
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
      * Fall back to enabled with no disabled sites if storage cannot
      * be read.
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