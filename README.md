# 67 Detector

67 Detector is a Chrome extension that automatically finds and highlights appearances of **67** while you browse the web.

Why did I make this? For shits and giggles.

## What is 67 Detector?

67 Detector scans webpage text for appearances of `67` and automatically highlights supported matches.

Supported formats include variations such as:

* `67`
* `6-7`
* `6/7`
* `6.7`
* `6+7`
* `6^7`
* `6 7`
* `6_7`
* `6:7`
* `6\7`
* `6,7`
* `6%7`
* `six seven`
* `six-seven`
* `sixseven`
* `sixty seven`
* `sixty-seven`
* `sixtyseven`
* `六七`
* `六 七`
* `June 7`

Written English forms are matched case-insensitively.

## Features

* **Automatic text detection** — scans webpages and highlights supported appearances of 67.
* **Multiple detection formats** — recognizes numeric, written, separated, and selected multilingual variants.
* **Dynamic webpage support** — detects content added after the initial page load, including content on many infinite-scroll and single-page websites.
* **Current-page detection count** — shows how many matches have been detected on the active page.
* **Lifetime detection count** — stores a running local total of detections across browsing sessions.
* **Global enable/disable** — temporarily turn detection off without uninstalling the extension.
* **Per-site disabling** — disable detection on specific websites while leaving it enabled elsewhere.
* **Local-first storage** — settings and statistics remain on the user's device.
* **No account required** — the extension works without sign-in or external services.

## Installation

67 Detector will be available through the **Chrome Web Store**.

**https://chromewebstore.google.com/detail/67%20Detector/fgnfpagkbolnjjaamokdpegcogipahlm**

## How It Works

67 Detector is built as a Chrome Manifest V3 extension.

A content script runs on supported webpages and scans visible text nodes for predefined 67 detection patterns. Matching text is identified using pattern-based matching and wrapped with lightweight highlight elements while preserving the original text and casing.

To support modern websites that load content dynamically, the extension uses a `MutationObserver` to detect newly added page content. Instead of relying only on a one-time scan when a page loads, the detector can process newly inserted text as users scroll or navigate through single-page applications.

The extension also includes safeguards to avoid unnecessary duplicate detector instances and repeated processing of already-handled content.

The popup communicates with the active page to display current detection information and manage extension controls. User preferences, disabled websites, and lifetime detection statistics are stored locally through Chrome's extension storage APIs.

## Privacy

67 Detector is designed to operate locally. The extension does **not** upload or transmit data.

No account is required, and the current version does not depend on an external server for detection.

The extension requires access to webpage content because it needs to read and highlight text on the pages where it runs. Chrome storage permissions are used to save extension settings, disabled websites, and local detection statistics.

All detection processing for the current version occurs inside the browser.

## Known Limitations

Known limitations include:

* Chrome internal pages such as `chrome://` pages cannot be scanned.
* Some protected, restricted, or inaccessible embedded frames may not be available to the extension.
* Editable text fields and certain interactive editing environments may be skipped to avoid interfering with user input.
* Highly complex web applications may contain page structures that are difficult to modify safely.
* Text contained inside images, screenshots, memes, videos, or other visual media is not currently detected.

If you find a website where 67 Detector behaves incorrectly, feel free to open an issue.

## Roadmap

### Next: Image Detection

The next major feature planned for 67 Detector is detecting appearances of `67` inside images.

The planned approach is local OCR-based image scanning, with the extension identifying eligible images, locating appearances of `67`, and drawing highlights over the detected digits while prioritizing browsing performance.

### Later: Meme Effects & Customization

Once the core detection systems are stable, additional optional customization may include:

* Alternative highlight styles
* Animations
* Sound effects
* Other unnecessarily dramatic reactions to finding 67

These would remain secondary to keeping the core extension lightweight and usable.

## Development & Contributing

67 Detector is open source, and feedback is welcome. If you use the extension and run into an issue, feel free to open a GitHub issue for things like:

Bugs or unexpected behavior
Websites where detection does not work correctly
False positives or missed detections
New ways of writing 67 that the detector should recognize
Performance issues
Feature ideas or other suggestions

The repository is primarily maintained as a personal project, so I am not currently accepting direct code contributions or pull requests.

## License

This project is licensed under the **MIT License**.

See [`LICENSE`](LICENSE) for details.
