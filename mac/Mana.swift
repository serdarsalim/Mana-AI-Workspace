// Mana for Mac: a small native shell around the production cockpit.
//
// Why it exists: the Chrome web app quits when its last window closes, so the
// red button threw away the open page. Here the red button (and ⌘W) only hides
// the window; Mana keeps running, and a Dock click shows it again as it was.
// ⌘Q quits.
//
// Sign-in: the page goes through Cloudflare Access and Google like in Chrome.
// Cookies live in the app's own persistent store on disk. Any session-only
// cookie for Mana's own hosts is re-saved with an expiry, so quitting or
// restarting the Mac never logs the owner out; only Cloudflare's own session
// length (set in Cloudflare) asks for Google again.
//
// Built with the Command Line Tools' swiftc, no Xcode: see build.sh.

import AppKit
import WebKit

/// The cockpit's address, written into Info.plist by build.sh from MANA_HOME_URL.
let homeURL: URL = {
  guard let s = Bundle.main.infoDictionary?["ManaHomeURL"] as? String, let u = URL(string: s), u.host != nil else {
    fatalError("Mana.app has no ManaHomeURL in its Info.plist: rebuild it with MANA_HOME_URL set (see build.sh)")
  }
  return u
}()

/// The home host's parent domain ("app.example.com" → "example.com"), whose
/// cookies count as Mana's own.
let homeDomain: String = {
  let labels = homeURL.host!.lowercased().split(separator: ".")
  return labels.suffix(2).joined(separator: ".")
}()

/// Hosts the shell keeps inside the window: Mana and its sign-in path.
/// Any other link a click opens goes to the default browser.
func isInsideHost(_ host: String?) -> Bool {
  guard let h = host?.lowercased() else { return false }
  return h == homeURL.host!.lowercased()
    || h.hasSuffix(".cloudflareaccess.com")
    || h == "accounts.google.com"
    || h.hasSuffix(".accounts.google.com")
}

/// Cookies worth keeping across quits: Mana's own and Cloudflare Access's.
func isSignInCookie(_ domain: String) -> Bool {
  let d = domain.lowercased()
  return d.hasSuffix(homeDomain) || d.hasSuffix("cloudflareaccess.com")
}

/// Safari's version, so Google sees the same browser Safari is.
func safariUserAgentSuffix() -> String {
  let v = Bundle(path: "/Applications/Safari.app")?
    .infoDictionary?["CFBundleShortVersionString"] as? String ?? "27.0"
  return "Version/\(v) Safari/605.1.15"
}

/// Mana's layout leaves the title bar's height free at the top: the sidebar's
/// background runs to the window's top edge with its content below the window
/// buttons, and the right-hand column starts below the bar too. Mana's own
/// pages only; the sign-in pages are left as they are.
func titleBarGap(_ h: CGFloat) -> String {
  let css = """
  .mana-sidebar { padding-top: \(Int(h))px; }
  .mana-sidebar + div, .mana-shell > .flex-row > .flex-col:first-child { padding-top: \(Int(h))px; }
  """
  return """
  if (location.host === "\(homeURL.host!)") {
    const s = document.createElement("style");
    s.textContent = `\(css)`;
    (document.head || document.documentElement).appendChild(s);
  }
  """
}

/// The strip over the title bar gap: drag moves the window, a double-click
/// zooms it, like any Mac title bar.
final class DragStrip: NSView {
  override var mouseDownCanMoveWindow: Bool { true }
  override func mouseDown(with e: NSEvent) {
    if e.clickCount == 2 { window?.performZoom(nil) } else { window?.performDrag(with: e) }
  }
}

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate,
  WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate
{
  var window: NSWindow!
  var web: WKWebView!

  func applicationDidFinishLaunching(_ n: Notification) {
    buildMenu()

    let config = WKWebViewConfiguration()
    config.websiteDataStore = .default()  // persistent, on disk
    config.applicationNameForUserAgent = safariUserAgentSuffix()
    config.preferences.javaScriptCanOpenWindowsAutomatically = true
    config.mediaTypesRequiringUserActionForPlayback = []
    drawAtScreenSpeed(config.preferences)

    web = WKWebView(frame: .zero, configuration: config)
    web.navigationDelegate = self
    web.uiDelegate = self
    web.allowsBackForwardNavigationGestures = false
    web.allowsMagnification = true
    if #available(macOS 13.3, *) { web.isInspectable = true }

    window = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 1280, height: 820),
      styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
      backing: .buffered, defer: false)
    // The page runs up under the window buttons, like Notes or Mail: the
    // sidebar's colour reaches the top edge. Mana's layout gets a gap the
    // height of the title bar (injected below), and a strip over that gap
    // moves the window when dragged.
    window.title = "Mana"
    window.titleVisibility = .hidden
    window.titlebarAppearsTransparent = true
    window.backgroundColor = NSColor(red: 5 / 255, green: 5 / 255, blue: 6 / 255, alpha: 1)
    window.minSize = NSSize(width: 360, height: 480)
    let root = NSView()
    web.frame = root.bounds
    web.autoresizingMask = [.width, .height]
    root.addSubview(web)
    window.contentView = root
    let bar = max(window.frame.height - window.contentLayoutRect.height, 28)
    let strip = DragStrip(frame: NSRect(x: 0, y: root.bounds.height - bar, width: root.bounds.width, height: bar))
    strip.autoresizingMask = [.width, .minYMargin]
    root.addSubview(strip)
    config.userContentController.addUserScript(
      WKUserScript(source: titleBarGap(bar), injectionTime: .atDocumentStart, forMainFrameOnly: true))
    window.delegate = self
    window.isReleasedWhenClosed = false
    window.center()
    window.setFrameAutosaveName("ManaMain")
    window.makeKeyAndOrderFront(nil)

    if #available(macOS 12.0, *) {
      bgWatch = web.observe(\.underPageBackgroundColor, options: [.initial, .new]) { [weak self] w, _ in
        self?.matchTitleBar(to: w.underPageBackgroundColor)
      }
    }

    web.load(URLRequest(url: homeURL))
    NSApp.activate(ignoringOtherApps: true)
  }

  var bgWatch: NSKeyValueObservation?

  /// WebKit draws a page about 60 times a second even on a 120 Hz screen, so a window dragged inside Mana moved in
  /// visible steps beside the Mac's own. This is the switch Safari shows in its feature flags; WebKit has no public call
  /// for it, so it's looked up by name, and on a macOS without it the page stays at 60.
  func drawAtScreenSpeed(_ preferences: WKPreferences) {
    let list = NSSelectorFromString("_features"), set = NSSelectorFromString("_setEnabled:forFeature:")
    let owner = WKPreferences.self as AnyObject
    guard owner.responds(to: list), preferences.responds(to: set),
      let features = owner.perform(list)?.takeUnretainedValue() as? [NSObject],
      let limit = features.first(where: {
        $0.responds(to: NSSelectorFromString("key")) && $0.value(forKey: "key") as? String == "PreferPageRenderingUpdatesNear60FPSEnabled"
      })
    else { return }
    typealias SetFeature = @convention(c) (NSObject, Selector, Bool, NSObject) -> Void
    unsafeBitCast(preferences.method(for: set), to: SetFeature.self)(preferences, set, false, limit)
  }

  /// Title bar takes the page's colour; the traffic lights follow light or dark.
  func matchTitleBar(to color: NSColor?) {
    guard let c = color?.usingColorSpace(.sRGB) else { return }
    window.backgroundColor = c
    let lum = 0.2126 * c.redComponent + 0.7152 * c.greenComponent + 0.0722 * c.blueComponent
    window.appearance = NSAppearance(named: lum < 0.5 ? .darkAqua : .aqua)
  }

  // The red button and ⌘W hide the window; Mana keeps running.
  func windowShouldClose(_ sender: NSWindow) -> Bool {
    sender.orderOut(nil)
    return false
  }

  func applicationShouldTerminateAfterLastWindowClosed(_ a: NSApplication) -> Bool { false }

  // A Dock click (or opening the app again) shows the window as it was.
  func applicationShouldHandleReopen(_ a: NSApplication, hasVisibleWindows: Bool) -> Bool {
    showWindow()
    return true
  }

  func applicationDidBecomeActive(_ n: Notification) {
    if !window.isVisible { showWindow() }
  }

  @objc func showWindow() {
    window.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)
  }

  // MARK: Sign-in that survives quitting

  /// Re-save session-only sign-in cookies with an expiry, so a quit keeps them.
  /// The token inside still expires when Cloudflare says; this only stops the
  /// app from forgetting a valid one.
  func pinSignInCookies() {
    let store = web.configuration.websiteDataStore.httpCookieStore
    store.getAllCookies { cookies in
      for c in cookies where c.isSessionOnly && isSignInCookie(c.domain) {
        var props = c.properties ?? [:]
        props[.expires] = Date().addingTimeInterval(30 * 24 * 3600)
        props.removeValue(forKey: .discard)
        if let pinned = HTTPCookie(properties: props) { store.setCookie(pinned) }
      }
    }
  }

  func webView(_ w: WKWebView, didFinish n: WKNavigation!) { pinSignInCookies() }

  func applicationWillTerminate(_ n: Notification) { pinSignInCookies() }

  // If the page's process dies (memory, a crash), bring it back.
  func webViewWebContentProcessDidTerminate(_ w: WKWebView) {
    w.load(URLRequest(url: w.url ?? homeURL))
  }

  // MARK: Links

  func webView(
    _ w: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    if action.shouldPerformDownload { return decisionHandler(.download) }
    guard let url = action.request.url else { return decisionHandler(.allow) }
    let scheme = url.scheme?.lowercased() ?? ""
    if scheme == "mailto" || scheme == "tel" || scheme == "facetime" {
      NSWorkspace.shared.open(url)
      return decisionHandler(.cancel)
    }
    let mainFrame = action.targetFrame?.isMainFrame ?? true
    let clicked = action.navigationType == .linkActivated
    let wantsNewTab = action.modifierFlags.contains(.command)
    if mainFrame && (scheme == "http" || scheme == "https")
      && ((clicked && !isInsideHost(url.host)) || (clicked && wantsNewTab))
    {
      NSWorkspace.shared.open(url)
      return decisionHandler(.cancel)
    }
    decisionHandler(.allow)
  }

  func webView(
    _ w: WKWebView, decidePolicyFor response: WKNavigationResponse,
    decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
  ) {
    decisionHandler(response.canShowMIMEType ? .allow : .download)
  }

  // window.open and target=_blank: Mana's own pages stay here, the rest open
  // in the default browser (Meet calls, outside links).
  func webView(
    _ w: WKWebView, createWebViewWith c: WKWebViewConfiguration,
    for action: WKNavigationAction, windowFeatures: WKWindowFeatures
  ) -> WKWebView? {
    if let url = action.request.url {
      if url.host?.lowercased() == homeURL.host { w.load(action.request) }
      else { NSWorkspace.shared.open(url) }
    }
    return nil
  }

  // MARK: Microphone, camera, files, dialogs

  @available(macOS 12.0, *)
  func webView(
    _ w: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
    initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
    decisionHandler: @escaping (WKPermissionDecision) -> Void
  ) {
    decisionHandler(origin.host == homeURL.host ? .grant : .deny)
  }

  func webView(
    _ w: WKWebView, runOpenPanelWith p: WKOpenPanelParameters,
    initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void
  ) {
    let panel = NSOpenPanel()
    panel.allowsMultipleSelection = p.allowsMultipleSelection
    panel.canChooseDirectories = p.allowsDirectories
    panel.canChooseFiles = true
    panel.beginSheetModal(for: window) { r in
      completionHandler(r == .OK ? panel.urls : nil)
    }
  }

  func webView(
    _ w: WKWebView, runJavaScriptAlertPanelWithMessage m: String,
    initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void
  ) {
    let a = NSAlert()
    a.messageText = m
    a.addButton(withTitle: "OK")
    a.beginSheetModal(for: window) { _ in completionHandler() }
  }

  func webView(
    _ w: WKWebView, runJavaScriptConfirmPanelWithMessage m: String,
    initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void
  ) {
    let a = NSAlert()
    a.messageText = m
    a.addButton(withTitle: "OK")
    a.addButton(withTitle: "Cancel")
    a.beginSheetModal(for: window) { r in completionHandler(r == .alertFirstButtonReturn) }
  }

  func webView(
    _ w: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String,
    defaultText: String?, initiatedByFrame frame: WKFrameInfo,
    completionHandler: @escaping (String?) -> Void
  ) {
    let a = NSAlert()
    a.messageText = prompt
    let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 280, height: 24))
    field.stringValue = defaultText ?? ""
    a.accessoryView = field
    a.addButton(withTitle: "OK")
    a.addButton(withTitle: "Cancel")
    a.beginSheetModal(for: window) { r in
      completionHandler(r == .alertFirstButtonReturn ? field.stringValue : nil)
    }
  }

  // MARK: Downloads go to ~/Downloads

  func webView(_ w: WKWebView, navigationAction: WKNavigationAction, didBecome d: WKDownload) {
    d.delegate = self
  }

  func webView(_ w: WKWebView, navigationResponse: WKNavigationResponse, didBecome d: WKDownload) {
    d.delegate = self
  }

  func download(
    _ d: WKDownload, decideDestinationUsing r: URLResponse, suggestedFilename name: String,
    completionHandler: @escaping (URL?) -> Void
  ) {
    let dir = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask)[0]
    var dest = dir.appendingPathComponent(name)
    let base = dest.deletingPathExtension().lastPathComponent
    let ext = dest.pathExtension
    var i = 1
    while FileManager.default.fileExists(atPath: dest.path) {
      dest = dir.appendingPathComponent(ext.isEmpty ? "\(base) \(i)" : "\(base) \(i).\(ext)")
      i += 1
    }
    completionHandler(dest)
  }

  func downloadDidFinish(_ d: WKDownload) {}

  // MARK: Menu (also what makes ⌘C, ⌘V and ⌘A work in the page)

  @objc func reload() { web.reload() }
  @objc func goHome() { web.load(URLRequest(url: homeURL)) }
  @objc func zoomIn() { web.pageZoom = min(web.pageZoom + 0.1, 3) }
  @objc func zoomOut() { web.pageZoom = max(web.pageZoom - 0.1, 0.5) }
  @objc func zoomReset() { web.pageZoom = 1 }

  func buildMenu() {
    let main = NSMenu()

    func item(_ title: String, _ action: Selector?, _ key: String, _ mods: NSEvent.ModifierFlags = .command) -> NSMenuItem {
      let i = NSMenuItem(title: title, action: action, keyEquivalent: key)
      i.keyEquivalentModifierMask = mods
      return i
    }
    func submenu(_ title: String, _ items: [NSMenuItem]) {
      let top = NSMenuItem()
      let m = NSMenu(title: title)
      items.forEach { m.addItem($0) }
      top.submenu = m
      main.addItem(top)
    }

    submenu("Mana", [
      item("About Mana", #selector(NSApplication.orderFrontStandardAboutPanel(_:)), ""),
      .separator(),
      item("Hide Mana", #selector(NSApplication.hide(_:)), "h"),
      item("Hide Others", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option]),
      .separator(),
      item("Quit Mana", #selector(NSApplication.terminate(_:)), "q"),
    ])
    submenu("Edit", [
      item("Undo", Selector(("undo:")), "z"),
      item("Redo", Selector(("redo:")), "z", [.command, .shift]),
      .separator(),
      item("Cut", #selector(NSText.cut(_:)), "x"),
      item("Copy", #selector(NSText.copy(_:)), "c"),
      item("Paste", #selector(NSText.paste(_:)), "v"),
      item("Paste and Match Style", #selector(NSTextView.pasteAsPlainText(_:)), "v", [.command, .option, .shift]),
      item("Select All", #selector(NSText.selectAll(_:)), "a"),
    ])
    submenu("View", [
      item("Reload", #selector(reload), "r"),
      item("Home", #selector(goHome), "H", [.command, .shift]),
      .separator(),
      item("Zoom In", #selector(zoomIn), "+"),
      item("Zoom Out", #selector(zoomOut), "-"),
      item("Actual Size", #selector(zoomReset), "0"),
      .separator(),
      item("Enter Full Screen", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control]),
    ])
    let windowMenu: [NSMenuItem] = [
      item("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m"),
      item("Close", #selector(NSWindow.performClose(_:)), "w"),
      .separator(),
      item("Show Mana", #selector(showWindow), "0", [.command, .option]),
    ]
    submenu("Window", windowMenu)
    NSApp.mainMenu = main
    NSApp.windowsMenu = main.items.last?.submenu
  }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
