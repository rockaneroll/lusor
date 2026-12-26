import AppKit
import CoreGraphics
import CryptoKit
import Network
import Security
import WebKit

struct Config {
  var top: Double?, left: Double?, right: Double?, bottom: Double?
  var gap: Double?, header: Double?, radius: Double?
  var port = 18804
  var rexBin = ""
  var configError: String?

  static let dir: URL = {
    if let custom = ProcessInfo.processInfo.environment["REXPHONE_HOME"], !custom.isEmpty {
      return URL(fileURLWithPath: custom)
    }
    return FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".rexphone")
  }()

  static func findRex() -> String {
    let fm = FileManager.default
    let home = fm.homeDirectoryForCurrentUser.path
    var candidates: [String] = []
    for root in ["/Applications", "\(home)/Applications"] {
      for app in ["Rex", "Rex Beta"] {
        candidates.append("\(root)/\(app).app/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex")
      }
    }
    candidates += ["/opt/homebrew/bin/rex", "/usr/local/bin/rex", "\(home)/.local/bin/rex"]
    return candidates.first { fm.isExecutableFile(atPath: $0) } ?? "rex"
  }

  static func load() -> Config {
    var c = Config()
    let url = dir.appendingPathComponent("config.json")
    if let data = try? Data(contentsOf: url) {
      if let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
        func num(_ k: String) -> Double? { (o[k] as? NSNumber)?.doubleValue }
        c.top = num("top"); c.left = num("left"); c.right = num("right"); c.bottom = num("bottom")
        c.gap = num("gap"); c.header = num("header"); c.radius = num("radius")
        if let p = o["port"] as? NSNumber {
          let val = p.intValue
          if val >= 1024 && val <= 65535 { c.port = val } else { c.configError = "port must be between 1024 and 65535" }
        }
        if let b = o["rex_bin"] as? String { c.rexBin = b }
      } else {
        c.configError = "\(url.path) isn't a valid JSON object"
      }
    }
    if let envPort = ProcessInfo.processInfo.environment["REXPHONE_PORT"],
       let parsed = Int(envPort), parsed >= 1024, parsed <= 65535 {
      c.port = parsed
    }
    if let bin = ProcessInfo.processInfo.environment["REX_BIN"], !bin.isEmpty { c.rexBin = bin }
    if c.rexBin.isEmpty { c.rexBin = findRex() }
    return c
  }
}

var config = Config.load()

enum Auth {
  static let file = Config.dir.appendingPathComponent("token")

  static let token: String = {
    let fm = FileManager.default
    try? fm.createDirectory(at: Config.dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    if let existing = try? String(contentsOf: file, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines), existing.count >= 32 {
      try? fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
      return existing
    }
    var bytes = [UInt8](repeating: 0, count: 32)
    _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
    let generated = bytes.map { String(format: "%02x", $0) }.joined()
    fm.createFile(atPath: file.path, contents: Data(generated.utf8), attributes: [.posixPermissions: 0o600])
    return generated
  }()

  static func matches(_ given: String?) -> Bool {
    guard let given else { return false }
    let a = Array(given.utf8), b = Array(token.utf8)
    guard a.count == b.count else { return false }
    return zip(a, b).reduce(0) { $0 | ($1.0 ^ $1.1) } == 0
  }
}

struct Insets: Equatable {
  var top, left, right, bottom, gap, header, radius: Double
  var floatHeader = 36.0
  var floatTop = 38.0, floatLeft = 0.0, floatRight = 0.0
}

enum RexChrome {
  static let domain = "com.superlogical.rex" as CFString

  static func value(_ key: String) -> Any? {
    CFPreferencesCopyAppValue("Workspace.\(key)" as CFString, domain)
  }

  static func read() -> Insets {
    CFPreferencesAppSynchronize(domain)
    let compact = value("paneDensity") as? String == "compact"
    let edge = compact ? 0.0 : 8.0
    var i = compact
      ? Insets(top: 41, left: edge, right: edge, bottom: edge, gap: 2, header: 35, radius: 0)
      : Insets(top: 46, left: edge, right: edge, bottom: edge, gap: 8, header: 36, radius: 10)
    let headers = value("paneHeaderVisibility") as? String
      ?? (((value("showsPaneHeaders") as? NSNumber)?.boolValue ?? true) ? "always" : "never")
    if headers != "always" { i.header = 0; i.floatHeader = 0 }
    let toolbar = value("toolbarBehavior") as? String ?? "alwaysShow"
    i.floatTop = i.top - edge
    if value("tabStyle") as? String != "vertical", toolbar != "alwaysShow" { i.top = edge; i.floatTop = 0 }
    if value("tabStyle") as? String == "vertical" {
      i.top = edge
      i.floatTop = 38
      let collapsed = (value("sidebarCollapsed") as? NSNumber)?.boolValue ?? false
      if !collapsed {
        let w = (value("sidebarWidth") as? NSNumber)?.doubleValue ?? 0
        if value("sidebarPosition") as? String == "right" {
          i.right = w; i.floatRight = w
        } else {
          i.left = w; i.floatLeft = w; i.floatTop = 0
        }
      }
    }
    if let t = config.top { i.top = t }
    if let l = config.left { i.left = l }
    if let r = config.right { i.right = r }
    if let b = config.bottom { i.bottom = b }
    if let g = config.gap { i.gap = g }
    if let h = config.header { i.header = h }
    if let r = config.radius { i.radius = r }
    return i
  }
}

func orNull(_ v: Any?) -> Any { v ?? NSNull() }

func log(_ s: String) {
  FileHandle.standardError.write(("[rexphone] " + s + "\n").data(using: .utf8)!)
}

func isAllowedPaneURL(_ url: URL) -> Bool {
  guard let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" else { return false }
  return url.host != nil
}

func isLoopbackControlURL(_ url: URL) -> Bool {
  guard url.scheme?.lowercased() == "http", let host = url.host?.lowercased() else { return false }
  return host == "127.0.0.1" || host == "localhost" || host == "::1"
}

func sha256Hex(_ text: String) -> String {
  SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
}

func isLocalDeviceTarget(_ target: String) -> Bool {
  target.hasPrefix("device:adb:") || target.hasPrefix("device:wda:") || target.hasPrefix("device:wda-udid-sha256:")
}

func isValidDeviceTarget(_ raw: String) -> Bool {
  let bad = raw.unicodeScalars.contains { $0.value < 0x21 || $0.value == 0x7f || $0 == "?" || $0 == "#" }
  guard !bad else { return false }
  if raw.hasPrefix("device:adb:") { return raw.count > "device:adb:".count }
  if raw.hasPrefix("device:cloud:") { return raw.count > "device:cloud:".count }
  if raw.hasPrefix("device:wda-udid-sha256:") {
    let digest = raw.dropFirst("device:wda-udid-sha256:".count)
    return digest.count == 64 && digest.unicodeScalars.allSatisfy {
      ($0.value >= 0x30 && $0.value <= 0x39) || ($0.value >= 0x61 && $0.value <= 0x66)
    }
  }
  if raw.hasPrefix("device:wda:") {
    let urlStr = String(raw.dropFirst("device:wda:".count))
    guard let parsed = URL(string: urlStr),
          let scheme = parsed.scheme?.lowercased(),
          scheme == "http" || scheme == "https",
          parsed.host != nil,
          parsed.user == nil,
          parsed.password == nil,
          parsed.query == nil,
          parsed.fragment == nil else {
      return false
    }
    return true
  }
  return false
}

enum Rex {
  static let queue = DispatchQueue(label: "rexphone.rex", attributes: .concurrent)

  @discardableResult
  static func run(_ args: [String]) -> Data? {
    let p = Process()
    if config.rexBin.contains("/") {
      p.executableURL = URL(fileURLWithPath: config.rexBin)
      p.arguments = args
    } else {
      p.executableURL = URL(fileURLWithPath: "/usr/bin/env")
      p.arguments = [config.rexBin] + args
    }
    let out = Pipe()
    p.standardOutput = out
    p.standardError = FileHandle.nullDevice
    do { try p.run() } catch { log("rex failed: \(error)"); return nil }
    let data = out.fileHandleForReading.readDataToEndOfFile()
    p.waitUntilExit()
    return p.terminationStatus == 0 ? data : nil
  }

  static func view(_ session: String) -> [String: Any]? {
    guard let payload = try? JSONSerialization.data(withJSONObject: ["session_id": session]),
          let args = String(data: payload, encoding: .utf8),
          let data = run(["api", "call", "session.view", args]) else { return nil }
    return try? JSONSerialization.jsonObject(with: data) as? [String: Any]
  }

  static func async(_ args: [String]) { queue.async { run(args) } }

  static var version: String?
  static func checkVersion() {
    queue.async {
      let v = run(["version"]).map { String(decoding: $0, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines) }
      DispatchQueue.main.async { version = v }
      if v == nil { log("can't run rex at \(config.rexBin); set rex_bin in ~/.rexphone/config.json") }
    }
  }

  struct Grid { let columns, rows, cellWidth, cellHeight: Double }

  static func size(block: String, session: String) -> (displayed: Bool, grid: Grid?)? {
    guard let data = run(["block", "call", "-s", session, "-b", block, "size"]),
          let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
    let shown = !((o["desired"] as? [Any]) ?? []).isEmpty
    func n(_ k: String) -> Double? { (o[k] as? NSNumber)?.doubleValue }
    guard let c = n("columns"), let r = n("rows"), let w = n("cell_width_px"), let h = n("cell_height_px") else {
      return (shown, nil)
    }
    return (shown, Grid(columns: c, rows: r, cellWidth: w, cellHeight: h))
  }

  static let labelQueue = DispatchQueue(label: "rexphone.label")
  static var pendingLabels: [String: (String, String)] = [:]
  static let labelLock = NSLock()

  static func setLabel(block: String, session: String, _ label: String) {
    labelLock.lock(); pendingLabels[block] = (session, label); labelLock.unlock()
    labelQueue.async {
      labelLock.lock(); let next = pendingLabels.removeValue(forKey: block); labelLock.unlock()
      guard let (session, label) = next else { return }
      run(["block", "rename", "-s", session, block, label])
    }
  }
}

final class OverlayWindow: NSWindow {
  override var canBecomeKey: Bool { true }
  override var canBecomeMain: Bool { true }
}

final class PhonePane: NSObject, WKNavigationDelegate, WKUIDelegate {
  let id: String
  let session: String
  var reuseKey: String?
  var displayTitle: String
  var controlURL: URL?
  var controlToken: String?
  var target: String
  let window: OverlayWindow
  let web: WKWebView
  let bar = NSView()
  let divider = NSView()
  let titleField = NSTextField(labelWithString: "")
  let backButton = NSButton()
  let homeButton = NSButton()
  let recentButton = NSButton()
  let shotButton = NSButton()
  let reloadButton = NSButton()
  let closeButton = NSButton()

  var lastError: String?
  var requestedURL: URL?
  var authenticatedURL: URL?
  var lastLabel = ""
  var visible = false
  var lastFrame = NSRect.zero
  var layoutKey = ""
  var settleUntil = Date.distantPast
  var lastActive = Date()
  var focusedInRex = false
  var pendingFocus = false

  static let barHeight: CGFloat = 32
  static let store = WKWebsiteDataStore(
    forIdentifier: UUID(uuid: (0x72, 0x65, 0x78, 0x70, 0x68, 0x6f, 0x6e, 0x65, 0x80, 0x01, 0x6c, 0x75, 0x73, 0x6f, 0x72, 0x01))
  )

  init(id: String, session: String, title: String?, reuseKey: String?, controlURL: URL?, controlToken: String?, target: String) {
    self.id = id
    self.session = session
    self.displayTitle = (title?.isEmpty == false ? title! : "Phone")
    self.reuseKey = (reuseKey?.isEmpty == false ? reuseKey : nil)
    self.controlURL = controlURL
    self.controlToken = controlToken
    self.target = target

    let conf = WKWebViewConfiguration()
    conf.websiteDataStore = PhonePane.store
    conf.preferences.isElementFullscreenEnabled = false
    conf.allowsAirPlayForMediaPlayback = false
    web = WKWebView(frame: .zero, configuration: conf)
    window = OverlayWindow(
      contentRect: NSRect(x: 0, y: 0, width: 380, height: 640),
      styleMask: [.borderless],
      backing: .buffered,
      defer: false
    )
    super.init()

    window.isReleasedWhenClosed = false
    window.hasShadow = false
    window.backgroundColor = .clear
    window.isOpaque = false
    window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]

    let root = NSView()
    root.wantsLayer = true
    root.layer?.cornerRadius = 10
    root.layer?.maskedCorners = [.layerMinXMinYCorner, .layerMaxXMinYCorner]
    root.layer?.masksToBounds = true
    root.layer?.backgroundColor = NSColor(srgbRed: 0.035, green: 0.035, blue: 0.043, alpha: 1).cgColor
    window.contentView = root

    bar.wantsLayer = true
    bar.layer?.backgroundColor = NSColor(srgbRed: 0.078, green: 0.078, blue: 0.086, alpha: 1).cgColor

    divider.wantsLayer = true
    divider.layer?.backgroundColor = NSColor(srgbRed: 0.16, green: 0.16, blue: 0.18, alpha: 1).cgColor
    bar.addSubview(divider)

    titleField.font = .systemFont(ofSize: 12, weight: .medium)
    titleField.textColor = NSColor(srgbRed: 0.90, green: 0.90, blue: 0.92, alpha: 1)
    titleField.lineBreakMode = .byTruncatingTail
    titleField.maximumNumberOfLines = 1
    bar.addSubview(titleField)

    let buttons: [(NSButton, String, String, Selector)] = [
      (backButton, "chevron.left", "Back", #selector(sendBack)),
      (homeButton, "circle", "Home", #selector(sendHome)),
      (recentButton, "square.on.square", "Recents", #selector(sendRecent)),
      (shotButton, "camera", "Save screenshot", #selector(takeToolbarShot)),
      (reloadButton, "arrow.clockwise", "Reload", #selector(reloadPane)),
      (closeButton, "xmark", "Close pane", #selector(closePane)),
    ]
    for (button, symbol, tip, sel) in buttons {
      button.image = NSImage(systemSymbolName: symbol, accessibilityDescription: tip)
      button.contentTintColor = NSColor(srgbRed: 0.72, green: 0.72, blue: 0.76, alpha: 1)
      button.bezelStyle = .accessoryBarAction
      button.isBordered = false
      button.toolTip = tip
      button.target = self
      button.action = sel
      bar.addSubview(button)
    }

    web.navigationDelegate = self
    web.uiDelegate = self
    web.setValue(false, forKey: "drawsBackground")

    root.addSubview(bar)
    root.addSubview(web)
    layout()
    updateChrome()

    NotificationCenter.default.addObserver(forName: NSWindow.didResizeNotification, object: window, queue: .main) { [weak self] _ in
      self?.layout()
    }
    NotificationCenter.default.addObserver(forName: NSWindow.didBecomeKeyNotification, object: window, queue: .main) { [weak self] _ in
      guard let self else { return }
      self.lastActive = Date()
      Rex.async(["focus", "-s", self.session, self.id])
    }
  }

  func layout() {
    guard let root = window.contentView else { return }
    let b = root.bounds
    let h = PhonePane.barHeight
    bar.frame = NSRect(x: 0, y: b.height - h, width: b.width, height: h)
    divider.frame = NSRect(x: 0, y: 0, width: b.width, height: 1)
    let btnW: CGFloat = 24
    let btnH: CGFloat = 22
    let btnY: CGFloat = 5
    let rightButtons = [backButton, homeButton, recentButton, shotButton, reloadButton, closeButton]
    let totalBtnsW = CGFloat(rightButtons.count) * btnW + 10
    var x = b.width - totalBtnsW + 2
    for button in rightButtons {
      button.frame = NSRect(x: x, y: btnY, width: btnW, height: btnH)
      x += btnW
    }
    titleField.frame = NSRect(x: 10, y: 7, width: max(30, b.width - totalBtnsW - 14), height: 18)
    web.frame = NSRect(x: 0, y: 0, width: b.width, height: max(0, b.height - h))
  }

  func updateChrome() {
    titleField.stringValue = displayTitle
    let interactive = controlURL != nil
    for button in [backButton, homeButton, recentButton] {
      button.isEnabled = interactive
      button.alphaValue = interactive ? 1.0 : 0.35
    }
    let label = String(displayTitle.prefix(80))
    if !label.isEmpty && label != lastLabel {
      lastLabel = label
      Rex.setLabel(block: id, session: session, label)
    }
  }

  func update(title: String?, url: URL?, controlURL: URL?, controlToken: String?, clearControl: Bool = false) {
    if let title, !title.isEmpty { displayTitle = title }
    if clearControl {
      self.controlURL = nil
      self.controlToken = nil
    } else if let controlURL {
      self.controlURL = controlURL
      self.controlToken = controlToken
    }
    if let url, url != requestedURL {
      load(url)
    }
    updateChrome()
  }

  func load(_ url: URL) {
    requestedURL = url
    authenticatedURL = url
    lastError = nil
    web.load(URLRequest(url: url))
  }

  func info() -> [String: Any] {
    [
      "blockId": id,
      "sessionId": session,
      "title": displayTitle,
      "url": sanitizedURLString(),
      "visible": visible,
      "loading": web.isLoading,
      "reuseKey": orNull(reuseKey),
      "hasControl": controlURL != nil,
      "target": target,
      "error": orNull(lastError),
    ]
  }

  func sanitizedURLString() -> String {
    guard let url = web.url ?? requestedURL else { return "" }
    guard var comps = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return url.absoluteString }
    if let items = comps.queryItems, items.contains(where: { $0.name == "token" }) {
      comps.queryItems = items.filter { $0.name != "token" }
      if comps.queryItems?.isEmpty == true { comps.queryItems = nil }
      return comps.url?.absoluteString ?? url.absoluteString
    }
    return url.absoluteString
  }

  func postBridgeAction(_ body: [String: Any]) {
    guard let base = controlURL else { return }
    let target = base.appendingPathComponent("action")
    guard let payload = try? JSONSerialization.data(withJSONObject: body) else { return }
    var req = URLRequest(url: target)
    req.httpMethod = "POST"
    req.timeoutInterval = 15
    req.setValue("application/json", forHTTPHeaderField: "Content-Type")
    if let tok = controlToken, !tok.isEmpty {
      req.setValue(tok, forHTTPHeaderField: "X-RexPhone-Bridge-Token")
    }
    req.httpBody = payload
    URLSession.shared.dataTask(with: req) { _, _, err in
      if let err { log("toolbar action error: \(err.localizedDescription)") }
    }.resume()
  }

  func reload(fromOrigin: Bool = false) {
    if let url = authenticatedURL, controlURL != nil || isLoopbackControlURL(url) {
      lastError = nil
      var req = URLRequest(url: url)
      if fromOrigin { req.cachePolicy = .reloadIgnoringLocalCacheData }
      web.load(req)
      return
    }
    if web.url != nil {
      if fromOrigin { web.reloadFromOrigin() } else { web.reload() }
    } else if let url = requestedURL {
      load(url)
    }
  }

  @objc func sendBack() { postBridgeAction(["type": "key", "key": "back"]) }
  @objc func sendHome() { postBridgeAction(["type": "key", "key": "home"]) }
  @objc func sendRecent() { postBridgeAction(["type": "key", "key": "recent"]) }
  @objc func reloadPane() { reload(fromOrigin: false) }
  @objc func closePane() { App.shared.closePaneAndBlock(id) }

  @objc func takeToolbarShot() {
    let dir = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Desktop")
    let outDir = FileManager.default.fileExists(atPath: dir.path) ? dir.path : NSTemporaryDirectory()
    let path = URL(fileURLWithPath: outDir).appendingPathComponent("rexphone-\(id.suffix(6))-\(Int(Date().timeIntervalSince1970)).png").path
    saveScreenshot(to: path) { result in
      switch result {
      case .success(let info):
        self.shotButton.toolTip = "Saved \(info.path)"
      case .failure(let err):
        log("screenshot failed: \(err.localizedDescription)")
      }
    }
  }

  func saveScreenshot(to path: String, done: @escaping (Result<(path: String, width: Int, height: Int), Error>) -> Void) {
    web.takeSnapshot(with: nil) { img, err in
      guard let img,
            let tiff = img.tiffRepresentation,
            let rep = NSBitmapImageRep(data: tiff),
            let png = rep.representation(using: .png, properties: [:]) else {
        done(.failure(err ?? NSError(domain: "rexphone", code: 1, userInfo: [NSLocalizedDescriptionKey: "snapshot failed"])))
        return
      }
      do {
        try png.write(to: URL(fileURLWithPath: path))
        done(.success((path, rep.pixelsWide, rep.pixelsHigh)))
      } catch {
        done(.failure(error))
      }
    }
  }

  func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) { lastError = nil }
  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { lastError = nil }
  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { recordError(error) }
  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { recordError(error) }

  func recordError(_ error: Error) {
    let e = error as NSError
    if e.domain == NSURLErrorDomain && e.code == NSURLErrorCancelled { return }
    lastError = e.localizedDescription
  }

  func webView(
    _ webView: WKWebView,
    decidePolicyFor navigationAction: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    if navigationAction.navigationType == .linkActivated, let url = navigationAction.request.url {
      if url.host != requestedURL?.host {
        NSWorkspace.shared.open(url)
        decisionHandler(.cancel)
        return
      }
    }
    decisionHandler(.allow)
  }

  func webView(
    _ webView: WKWebView,
    createWebViewWith configuration: WKWebViewConfiguration,
    for navigationAction: WKNavigationAction,
    windowFeatures: WKWindowFeatures
  ) -> WKWebView? {
    if let url = navigationAction.request.url {
      NSWorkspace.shared.open(url)
    }
    return nil
  }

  func close() {
    window.orderOut(nil)
    window.close()
  }
}

struct RexWindow { let number: Int; let name: String; let bounds: CGRect }

final class Tracker {
  var views: [String: [String: Any]] = [:]
  var displayed: [String: Bool] = [:]
  var grids: [String: Rex.Grid] = [:]
  var windowSession: [Int: String] = [:]
  var pendingPair: (Int, String)?
  var focusedSession: String?
  var refreshing = Set<String>()
  var dirty = Set<String>()
  var eventsProcess: Process?
  var insets = RexChrome.read()

  func start() {
    Timer.scheduledTimer(withTimeInterval: 1.0 / 60.0, repeats: true) { [weak self] _ in self?.tick() }
    Timer.scheduledTimer(withTimeInterval: 0.2, repeats: true) { [weak self] _ in
      self?.insets = RexChrome.read()
      self?.learnWindows()
    }
    Timer.scheduledTimer(withTimeInterval: 1.0, repeats: true) { [weak self] _ in self?.refreshAll() }
    startEvents()
  }

  func startEvents() {
    let p = Process()
    if config.rexBin.contains("/") {
      p.executableURL = URL(fileURLWithPath: config.rexBin)
      p.arguments = ["events", "--all", "--json"]
    } else {
      p.executableURL = URL(fileURLWithPath: "/usr/bin/env")
      p.arguments = [config.rexBin, "events", "--all", "--json"]
    }
    let out = Pipe()
    p.standardOutput = out
    p.standardError = FileHandle.nullDevice
    out.fileHandleForReading.readabilityHandler = { [weak self] h in
      let d = h.availableData
      if d.isEmpty { return }
      DispatchQueue.main.async { self?.refreshAll() }
    }
    p.terminationHandler = { [weak self] _ in
      DispatchQueue.main.asyncAfter(deadline: .now() + 2) { self?.startEvents() }
    }
    do { try p.run(); eventsProcess = p } catch { log("events failed: \(error)") }
  }

  func refreshAll() {
    for s in Set(App.shared.panes.values.map(\.session)) { refresh(s) }
  }

  func refresh(_ session: String) {
    if refreshing.contains(session) { dirty.insert(session); return }
    refreshing.insert(session)
    let ids = App.shared.panes.values.filter { $0.session == session }.map(\.id)
    Rex.queue.async {
      let v = Rex.view(session)
      var shown: [String: Bool] = [:]
      var grids: [String: Rex.Grid] = [:]
      for id in ids {
        guard let sz = Rex.size(block: id, session: session) else { continue }
        shown[id] = sz.displayed
        if let g = sz.grid { grids[id] = g }
      }
      DispatchQueue.main.async {
        self.refreshing.remove(session)
        for (id, d) in shown { self.displayed[id] = d }
        for (id, g) in grids { self.grids[id] = g }
        if let v { self.views[session] = v; self.reconcile(session) }
        if self.dirty.remove(session) != nil { self.refresh(session) }
      }
    }
  }

  func reconcile(_ session: String) {
    guard let v = views[session] else { return }
    let ids = Set(Tracker.allBlockIDs(v))
    for p in App.shared.panes.values where p.session == session && !ids.contains(p.id) {
      App.shared.closePane(p.id)
    }
  }

  static func allBlockIDs(_ v: [String: Any]) -> [String] {
    var out: [String] = []
    for w in v["windows"] as? [[String: Any]] ?? [] {
      for l in w["layers"] as? [[String: Any]] ?? [] {
        for b in l["blocks"] as? [[String: Any]] ?? [] {
          if let id = b["block_id"] as? String { out.append(id) }
        }
      }
    }
    return out
  }

  static func rexWindows() -> (rex: [RexWindow], order: [Int]) {
    let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
    var rex: [RexWindow] = []
    var order: [Int] = []
    for w in list {
      guard let n = w[kCGWindowNumber as String] as? Int else { continue }
      order.append(n)
      let owner = w[kCGWindowOwnerName as String] as? String ?? ""
      let layer = w[kCGWindowLayer as String] as? Int ?? 0
      guard layer == 0, owner == "Rex" || owner.hasPrefix("Rex ") else { continue }
      guard let bd = w[kCGWindowBounds as String] as? NSDictionary,
            let r = CGRect(dictionaryRepresentation: bd), r.width > 200, r.height > 200 else { continue }
      rex.append(RexWindow(number: n, name: w[kCGWindowName as String] as? String ?? "", bounds: r))
    }
    return (rex, order)
  }

  static func placement(of id: String, in view: [String: Any]) -> (rect: CGRect, floating: Bool)? {
    guard let active = view["active_window_id"] as? String,
          let windows = view["windows"] as? [[String: Any]],
          let win = windows.first(where: { w in
            (w["layers"] as? [[String: Any]] ?? []).contains { l in
              (l["blocks"] as? [[String: Any]] ?? []).contains { $0["block_id"] as? String == id }
            }
          }),
          win["window_id"] as? String == active else { return nil }
    if let z = win["zoomed_block_id"] as? String, !z.isEmpty {
      return z == id ? (CGRect(x: 0, y: 0, width: 1, height: 1), false) : nil
    }
    for l in win["layers"] as? [[String: Any]] ?? [] {
      if let r = find(id, in: l["layout"]) {
        if l["kind"] as? String == "tiled" { return (r, false) }
        if (l["state"] as? String) == "minimized" { return nil }
        return (r, true)
      }
    }
    return nil
  }

  static func rect(_ any: Any?) -> CGRect? {
    guard let a = any as? [NSNumber], a.count == 4 else { return nil }
    return CGRect(x: a[0].doubleValue, y: a[1].doubleValue, width: a[2].doubleValue, height: a[3].doubleValue)
  }

  static func find(_ id: String, in node: Any?) -> CGRect? {
    if let d = node as? [String: Any] {
      if d["block_id"] as? String == id { return rect(d["rect"]) }
      for (_, v) in d { if let r = find(id, in: v) { return r } }
    } else if let a = node as? [Any] {
      for v in a { if let r = find(id, in: v) { return r } }
    }
    return nil
  }

  static func focused(in view: [String: Any]) -> String? {
    guard let active = view["active_window_id"] as? String,
          let w = (view["windows"] as? [[String: Any]])?.first(where: { $0["window_id"] as? String == active }) else { return nil }
    return w["focused_block_id"] as? String
  }

  func tick() {
    let panes = App.shared.panes.values
    if panes.isEmpty { return }
    let (rexWins, order) = Tracker.rexWindows()
    let rexActive = NSWorkspace.shared.frontmostApplication?.bundleIdentifier?.hasPrefix("com.superlogical.rex") == true
    let primaryHeight = NSScreen.screens.first?.frame.height ?? 0

    for p in panes {
      guard displayed[p.id] == true, let v = views[p.session], let place = Tracker.placement(of: p.id, in: v) else {
        hide(p); continue
      }
      let ins = insets
      let frac = place.rect
      guard let rw = window(for: p, place, v, rexWins, primaryHeight) else { hide(p); continue }

      let key = "\(frac) \(place.floating) \(ins) \(rw.number)"
      if key != p.layoutKey {
        p.layoutKey = key
        p.settleUntil = Date().addingTimeInterval(0.35)
        if p.window.isKeyWindow { p.pendingFocus = true }
      }
      if Date() < p.settleUntil { hide(p); continue }
      let (body, radius) = Tracker.body(frac, floating: place.floating, in: rw.bounds, ins)
      if let l = p.window.contentView?.layer, l.cornerRadius != CGFloat(radius) { l.cornerRadius = CGFloat(radius) }
      guard body.width > 20, body.height > 20 else { hide(p); continue }
      let x0 = body.minX.rounded(.up), x1 = body.maxX.rounded(.down)
      let y0 = body.minY.rounded(.up), y1 = body.maxY.rounded(.down)
      let ns = NSRect(x: x0, y: primaryHeight - y1, width: x1 - x0, height: y1 - y0)
      if ns != p.lastFrame { p.window.setFrame(ns, display: true); p.lastFrame = ns }

      let mine = p.window.windowNumber
      let iMine = order.firstIndex(of: mine), iRex = order.firstIndex(of: rw.number)
      let ours = Set(App.shared.panes.values.map { $0.window.windowNumber })
      var stacked = false
      if let iMine, let iRex, iMine < iRex {
        stacked = order[(iMine + 1)..<iRex].allSatisfy { ours.contains($0) }
      }
      if !p.visible || !stacked { p.window.order(.above, relativeTo: rw.number) }
      p.visible = true
      if p.pendingFocus {
        p.pendingFocus = false
        App.shared.focus(p)
      }

      let isFocused = Tracker.focused(in: v) == p.id
      if isFocused && !p.focusedInRex && rexActive {
        App.shared.focus(p)
      }
      p.focusedInRex = isFocused
    }
  }

  func learnWindows() {
    let wins = Tracker.rexWindows().rex
    let live = Set(wins.map(\.number))
    windowSession = windowSession.filter { live.contains($0.key) }
    focusedSession = (RexChrome.value("lastFocusedSession") as? Data)
      .flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }?["sessionID"] as? String
    let rexActive = NSWorkspace.shared.frontmostApplication?.bundleIdentifier?.hasPrefix("com.superlogical.rex") == true
    guard rexActive, let front = wins.first, let session = focusedSession else { pendingPair = nil; return }
    if let p = pendingPair, p.0 == front.number, p.1 == session {
      windowSession = windowSession.filter { $0.value != session }
      windowSession[front.number] = session
    }
    pendingPair = (front.number, session)
  }

  func window(for p: PhonePane, _ place: (rect: CGRect, floating: Bool), _ v: [String: Any], _ rexWins: [RexWindow], _ primaryHeight: CGFloat) -> RexWindow? {
    if let w = rexWins.first(where: { windowSession[$0.number] == p.session }) { return w }
    let label = v["label"] as? String ?? ""
    if !label.isEmpty {
      let matched = rexWins.filter { !$0.name.isEmpty && ($0.name == label || $0.name.hasSuffix(" - \(label)")) }
      if matched.count == 1, let w = matched.first, windowSession[w.number] == nil { return w }
    }
    guard p.session == focusedSession else { return nil }
    let free = rexWins.filter { windowSession[$0.number] == nil }
    if free.count == 1 { return free[0] }
    guard free.count > 1, let g = grids[p.id] else { return nil }
    let ranked = free.map { ($0, score($0)) }.sorted { $0.1 < $1.1 }
    return ranked[1].1 - ranked[0].1 > 2 ? ranked[0].0 : nil
    func score(_ w: RexWindow) -> Double {
      let body = Tracker.body(place.rect, floating: place.floating, in: w.bounds, insets).body
      let s = Tracker.scale(at: w.bounds, primaryHeight: primaryHeight)
      return abs(body.width - g.columns * g.cellWidth / s) + abs(body.height - g.rows * g.cellHeight / s)
    }
  }

  static func body(_ frac: CGRect, floating: Bool, in b: CGRect, _ ins: Insets) -> (body: CGRect, radius: Double) {
    let area = floating
      ? CGRect(x: b.minX + ins.floatLeft, y: b.minY + ins.floatTop,
               width: b.width - ins.floatLeft - ins.floatRight, height: b.height - ins.floatTop)
      : CGRect(x: b.minX + ins.left, y: b.minY + ins.top,
               width: b.width - ins.left - ins.right, height: b.height - ins.top - ins.bottom)
    var card = CGRect(x: area.minX + frac.minX * area.width, y: area.minY + frac.minY * area.height,
                      width: frac.width * area.width, height: frac.height * area.height)
    var header = ins.header, radius = ins.radius
    if floating {
      card = card.insetBy(dx: 2, dy: 2)
      header = ins.floatHeader; radius = 10
    } else {
      let g = ins.gap / 2, eps = 0.001
      if frac.minX > eps { card.origin.x += g; card.size.width -= g }
      if frac.maxX < 1 - eps { card.size.width -= g }
      if frac.minY > eps { card.origin.y += g; card.size.height -= g }
      if frac.maxY < 1 - eps { card.size.height -= g }
    }
    return (CGRect(x: card.minX, y: card.minY + header, width: card.width, height: card.height - header), radius)
  }

  static func scale(at r: CGRect, primaryHeight: CGFloat) -> Double {
    let center = NSPoint(x: r.midX, y: primaryHeight - r.midY)
    return Double(NSScreen.screens.first { $0.frame.contains(center) }?.backingScaleFactor ?? 2)
  }

  func hide(_ p: PhonePane) {
    if p.visible { p.window.orderOut(nil); p.visible = false }
  }
}

final class Server {
  var listener: NWListener!

  static func refuse(method: String, path: String, headers: [String: String]) -> (Int, String)? {
    if headers["origin"] != nil || headers["sec-fetch-site"] != nil || headers["sec-fetch-mode"] != nil {
      return (403, "rexphone rejects browser cross-origin requests")
    }
    let host = (headers["host"] ?? "").lowercased()
    guard host == "127.0.0.1:\(config.port)" || host == "localhost:\(config.port)" else {
      return (403, "rexphone only accepts requests to 127.0.0.1:\(config.port)")
    }
    guard Auth.matches(headers["x-rexphone-token"]) else {
      return (401, "missing or invalid X-RexPhone-Token header")
    }
    let route = path.split(separator: "?").first.map(String.init) ?? path
    switch (method, route) {
    case ("GET", "/health"), ("GET", "/panes"),
         ("POST", "/panes"), ("POST", "/panes/update"),
         ("POST", "/panes/focus"), ("POST", "/panes/close"),
         ("POST", "/panes/screenshot"):
      return nil
    case (_, "/health"), (_, "/panes"), (_, "/panes/update"),
         (_, "/panes/focus"), (_, "/panes/close"), (_, "/panes/screenshot"):
      return (405, "method \(method) not allowed for \(route)")
    default:
      return (404, "unknown route \(route)")
    }
  }

  func start() {
    do {
      let params = NWParameters.tcp
      params.requiredLocalEndpoint = NWEndpoint.hostPort(host: "127.0.0.1", port: NWEndpoint.Port(rawValue: UInt16(config.port))!)
      params.allowLocalEndpointReuse = true
      listener = try NWListener(using: params)
    } catch { log("listen failed: \(error)"); exit(1) }
    listener.newConnectionHandler = { conn in
      conn.start(queue: .main)
      self.read(conn, Data())
    }
    listener.stateUpdateHandler = { st in
      if case .failed(let e) = st { log("listener failed: \(e)"); exit(1) }
    }
    listener.start(queue: .main)
  }

  func read(_ conn: NWConnection, _ sofar: Data) {
    conn.receive(minimumIncompleteLength: 1, maximumLength: 1 << 20) { data, _, done, _ in
      var buf = sofar
      if let data { buf.append(data) }
      if buf.count > (1 << 21) { conn.cancel(); return }
      guard let split = buf.range(of: Data("\r\n\r\n".utf8)) else {
        return done ? conn.cancel() : self.read(conn, buf)
      }
      let head = String(decoding: buf[..<split.lowerBound], as: UTF8.self)
      let lines = head.split(separator: "\r\n")
      var headers: [String: String] = [:]
      for line in lines.dropFirst() {
        guard let c = line.firstIndex(of: ":") else { continue }
        headers[line[..<c].lowercased()] = line[line.index(after: c)...].trimmingCharacters(in: .whitespaces)
      }
      let length = Int(headers["content-length"] ?? "") ?? 0
      let body = buf[split.upperBound...]
      if body.count < length && !done { return self.read(conn, buf) }
      let req = lines.first?.split(separator: " ") ?? []
      let method = req.first.map(String.init) ?? ""
      let path = req.dropFirst().first.map(String.init) ?? "/"
      let respond = { (status: Int, out: Any) in
        let bytes = (try? JSONSerialization.data(withJSONObject: out, options: [.fragmentsAllowed])) ?? Data("{}".utf8)
        let reason = HTTPURLResponse.localizedString(forStatusCode: status)
        let top = "HTTP/1.1 \(status) \(reason)\r\ncontent-type: application/json\r\ncontent-length: \(bytes.count)\r\nconnection: close\r\n\r\n"
        conn.send(content: Data(top.utf8) + bytes, completion: .contentProcessed { _ in conn.cancel() })
      }
      if let refusal = Server.refuse(method: method, path: path, headers: headers) {
        return respond(refusal.0, ["error": refusal.1])
      }
      let slice = length > 0 ? Data(body.prefix(length)) : Data(body)
      let input = slice.isEmpty ? [:] : ((try? JSONSerialization.jsonObject(with: slice)) as? [String: Any] ?? [:])
      App.shared.handle(method: method, path: path, input: input, reply: respond)
    }
  }
}

final class App: NSObject, NSApplicationDelegate {
  static let shared = App()
  static let closedTombstoneTTL: TimeInterval = 120
  var panes: [String: PhonePane] = [:]
  var closedIds: [String: Date] = [:]
  let tracker = Tracker()
  let server = Server()

  func applicationDidFinishLaunching(_ n: Notification) {
    try? FileManager.default.createDirectory(at: Config.dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    _ = Auth.token
    Rex.checkVersion()
    if let e = config.configError { log(e) }
    buildMenu()
    server.start()
    tracker.start()
    NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] e in self?.key(e) == true ? nil : e }
    log("listening on 127.0.0.1:\(config.port)")
  }

  func buildMenu() {
    let main = NSMenu()
    let appItem = NSMenuItem(); main.addItem(appItem)
    let appMenu = NSMenu(); appItem.submenu = appMenu
    appMenu.addItem(withTitle: "Quit RexPhone", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
    let editItem = NSMenuItem(); main.addItem(editItem)
    let edit = NSMenu(title: "Edit"); editItem.submenu = edit
    edit.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
    let redo = edit.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "z")
    redo.keyEquivalentModifierMask = [.command, .shift]
    edit.addItem(.separator())
    edit.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
    edit.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
    edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
    edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
    NSApp.mainMenu = main
  }

  var keyPane: PhonePane? { panes.values.first { $0.window.isKeyWindow } }

  func key(_ e: NSEvent) -> Bool {
    guard let p = keyPane else { return false }
    let m = e.modifierFlags.intersection(.deviceIndependentFlagsMask)
    let c = e.charactersIgnoringModifiers?.lowercased() ?? ""
    if m == .command {
      switch c {
      case "r": p.reload(fromOrigin: false); return true
      case "w": closePaneAndBlock(p.id); return true
      default: break
      }
    }
    if m == [.command, .shift], c == "r" {
      p.reload(fromOrigin: true)
      return true
    }
    if m == [.control, .option] || m == [.control, .option, .function] || m == [.control, .option, .numericPad, .function] {
      let dir: String? = [123: "left", 124: "right", 125: "down", 126: "up"][Int(e.keyCode)]
      if let dir { returnToRex(p, focus: dir); return true }
    }
    if m == [.control, .option], c == "`" { returnToRex(p, focus: nil); return true }
    return false
  }

  func returnToRex(_ p: PhonePane, focus dir: String?) {
    p.focusedInRex = true
    activateRex()
    if let dir { Rex.async(["focus", "-s", p.session, "-b", p.id, dir]) }
  }

  func activateRex() {
    _ = NSRunningApplication.runningApplications(withBundleIdentifier: "com.superlogical.rex").first?.activate()
      ?? NSWorkspace.shared.runningApplications.first { $0.localizedName?.hasPrefix("Rex") == true && $0.activationPolicy == .regular }?.activate()
  }

  func focus(_ p: PhonePane) {
    p.lastActive = Date()
    guard p.visible else { p.pendingFocus = true; return }
    NSApp.activate(ignoringOtherApps: true)
    p.window.makeKey()
    p.window.makeFirstResponder(p.web)
  }

  func pruneClosedIds(_ now: Date = Date()) {
    closedIds = closedIds.filter { now.timeIntervalSince($0.value) < App.closedTombstoneTTL }
  }

  func isClosed(_ id: String) -> Bool {
    let now = Date()
    pruneClosedIds(now)
    return closedIds[id] != nil
  }

  func markClosed(_ id: String) {
    let now = Date()
    pruneClosedIds(now)
    closedIds[id] = now
  }

  func closePane(_ id: String) {
    guard let p = panes.removeValue(forKey: id) else { return }
    p.close()
  }

  func closePaneAndBlock(_ id: String) {
    markClosed(id)
    if let p = panes.removeValue(forKey: id) {
      let session = p.session
      p.close()
      Rex.async(["block", "close", "-s", session, id])
    } else {
      Rex.async(["block", "close", id])
    }
  }

  func resolve(_ raw: Any?) -> PhonePane? {
    let s = (raw as? String) ?? ""
    if s.isEmpty { return panes.values.max { $0.lastActive < $1.lastActive } }
    if let p = panes[s] { return p }
    let byReuse = panes.values.filter { $0.reuseKey == s }
    if byReuse.count == 1 { return byReuse[0] }
    let matches = panes.values.filter { $0.id.hasSuffix(s) || $0.displayTitle.localizedCaseInsensitiveContains(s) }
    return matches.count == 1 ? matches[0] : nil
  }

  func parseControl(_ input: [String: Any]) -> Result<(URL?, String?, Bool), Error> {
    if input["controlUrl"] is NSNull {
      return .success((nil, nil, true))
    }
    guard let raw = input["controlUrl"] as? String, !raw.isEmpty else {
      return .success((nil, nil, false))
    }
    guard let parsed = URL(string: raw), isLoopbackControlURL(parsed) else {
      return .failure(NSError(domain: "rexphone", code: 2, userInfo: [NSLocalizedDescriptionKey: "controlUrl must be an http://127.0.0.1 or http://localhost URL"]))
    }
    let tok = input["controlToken"] as? String
    return .success((parsed, tok, false))
  }

  func handle(method: String, path: String, input: [String: Any], reply: @escaping (Int, Any) -> Void) {
    let ok = { (v: Any) in reply(200, v) }
    let fail = { (s: String) in reply(400, ["error": s]) }
    let route = path.split(separator: "?").first.map(String.init) ?? path

    switch (method, route) {
    case ("GET", "/health"):
      let wins = Tracker.rexWindows().rex
      return ok([
        "ok": true,
        "pid": ProcessInfo.processInfo.processIdentifier,
        "panes": panes.count,
        "version": Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0.1.0",
        "port": config.port,
        "rex_bin": config.rexBin,
        "rex_version": orNull(Rex.version),
        "rex_windows": wins.count,
        "window_names": wins.isEmpty ? NSNull() as Any : wins.contains { !$0.name.isEmpty } as Any,
        "config_error": orNull(config.configError),
      ])

    case ("GET", "/panes"):
      return ok(["panes": panes.values.sorted { $0.lastActive > $1.lastActive }.map { $0.info() }])

    case ("POST", "/panes"):
      if let blockId = input["blockId"] as? String, !blockId.isEmpty, isClosed(blockId) {
        return reply(410, ["closed": true, "blockId": blockId, "error": "pane was closed"])
      }
      guard let urlRaw = input["url"] as? String, let url = URL(string: urlRaw), isAllowedPaneURL(url) else {
        return fail("url must be a valid http:// or https:// URL")
      }
      let title = input["title"] as? String
      let reuseKey = (input["reuseKey"] as? String).flatMap { $0.isEmpty ? nil : $0 }
      let shouldFocus = input["focus"] as? Bool ?? false
      let localOnly = input["localOnly"] as? Bool ?? false
      let control: (URL?, String?, Bool)
      switch parseControl(input) {
      case .success(let c): control = c
      case .failure(let err): return fail(err.localizedDescription)
      }

      let rawTarget = (input["target"] as? String).flatMap { $0.isEmpty ? nil : $0 }
      let target: String
      if let ctrlURL = control.0 {
        if let rawTarget {
          guard isValidDeviceTarget(rawTarget) else { return fail("invalid device target") }
          target = rawTarget
        } else {
          target = "control-sha256:\(sha256Hex(ctrlURL.absoluteString))"
        }
        if localOnly && !isLocalDeviceTarget(target) {
          return fail("local-only request cannot bind to a non-local target")
        }
      } else {
        if localOnly { return fail("local-only request cannot open a URL pane") }
        let urlTarget = "url-sha256:\(sha256Hex(urlRaw))"
        if let rawTarget, rawTarget != urlTarget { return fail("url target does not match url") }
        target = urlTarget
      }

      if let reuseKey, let existing = panes.values.first(where: { $0.reuseKey == reuseKey }) {
        let reqBlockId = input["blockId"] as? String
        if existing.id == reqBlockId {
          if existing.controlURL != nil && existing.target != target {
            return reply(409, [
              "conflict": true,
              "existingBlockId": existing.id,
              "reuseKey": reuseKey,
              "error": "pane \"\(existing.id)\" is already bound to a different target",
            ])
          }
          let shouldClearControl = control.2 || (control.0 == nil && url != existing.requestedURL)
          existing.target = target
          existing.update(title: title, url: url, controlURL: control.0, controlToken: control.1, clearControl: shouldClearControl)
          if shouldFocus { focus(existing) }
          var out = existing.info()
          out["reused"] = true
          return ok(out)
        }
        let localOk = !localOnly || isLocalDeviceTarget(existing.target)
        if existing.target == target && localOk {
          if shouldFocus { focus(existing) }
          var out = existing.info()
          out["reused"] = true
          return ok(out)
        }
        return reply(409, [
          "conflict": true,
          "existingBlockId": existing.id,
          "reuseKey": reuseKey,
          "error": "reuse key \"\(reuseKey)\" is already bound to a different target",
        ])
      }

      guard let blockId = input["blockId"] as? String, !blockId.isEmpty,
            let sessionId = input["sessionId"] as? String, !sessionId.isEmpty else {
        return fail("blockId and sessionId are required")
      }
      if let existing = panes[blockId] {
        if existing.controlURL != nil && existing.target != target {
          return reply(409, [
            "conflict": true,
            "existingBlockId": existing.id,
            "error": "pane \"\(existing.id)\" is already bound to a different target",
          ])
        }
        existing.reuseKey = reuseKey ?? existing.reuseKey
        let shouldClearControl = control.2 || (control.0 == nil && url != existing.requestedURL)
        existing.target = target
        existing.update(title: title, url: url, controlURL: control.0, controlToken: control.1, clearControl: shouldClearControl)
        if shouldFocus { focus(existing) }
        var out = existing.info()
        out["reused"] = true
        return ok(out)
      }

      let pane = PhonePane(
        id: blockId,
        session: sessionId,
        title: title,
        reuseKey: reuseKey,
        controlURL: control.0,
        controlToken: control.1,
        target: target
      )
      panes[blockId] = pane
      tracker.refresh(sessionId)
      pane.load(url)
      log("pane \(blockId.suffix(6)) opened")
      if shouldFocus { focus(pane) }
      var out = pane.info()
      out["reused"] = false
      return ok(out)

    case ("POST", "/panes/update"):
      guard let pane = resolve(input["blockId"]) else { return fail("pane not found") }
      if input["urlOnly"] as? Bool == true && pane.controlURL != nil {
        return reply(409, ["conflict": true, "blockId": pane.id, "error": "pane is not a URL pane"])
      }
      var newURL: URL? = nil
      var newURLRaw: String? = nil
      if let urlRaw = input["url"] as? String, !urlRaw.isEmpty {
        guard let parsed = URL(string: urlRaw), isAllowedPaneURL(parsed) else {
          return fail("url must be a valid http:// or https:// URL")
        }
        newURL = parsed
        newURLRaw = urlRaw
      }
      let control: (URL?, String?, Bool)
      switch parseControl(input) {
      case .success(let c): control = c
      case .failure(let err): return fail(err.localizedDescription)
      }
      let nextTarget: String? = (newURLRaw != nil && control.0 == nil && (control.2 || pane.controlURL == nil))
        ? "url-sha256:\(sha256Hex(newURLRaw!))"
        : nil
      if let expectedTarget = input["expectedTarget"] as? String, !expectedTarget.isEmpty {
        let alreadyAtTarget = nextTarget != nil && pane.target == nextTarget
        if pane.target != expectedTarget && !alreadyAtTarget {
          return reply(409, ["conflict": true, "blockId": pane.id, "error": "pane was retargeted concurrently"])
        }
      }
      if let nextTarget { pane.target = nextTarget }
      pane.update(title: input["title"] as? String, url: newURL, controlURL: control.0, controlToken: control.1, clearControl: control.2)
      pane.lastActive = Date()
      return ok(pane.info())

    case ("POST", "/panes/focus"):
      guard let pane = resolve(input["blockId"]) else { return fail("pane not found") }
      Rex.async(["focus", "-s", pane.session, pane.id])
      focus(pane)
      return ok(pane.info())

    case ("POST", "/panes/close"):
      if let pane = resolve(input["blockId"]) {
        let closedId = pane.id
        closePaneAndBlock(closedId)
        return ok(["closed": closedId])
      }
      if let rawId = input["blockId"] as? String, !rawId.isEmpty, isClosed(rawId) {
        return ok(["closed": rawId])
      }
      return fail("pane not found")

    case ("POST", "/panes/screenshot"):
      guard let pane = resolve(input["blockId"]) else { return fail("pane not found") }
      let defaultPath = NSTemporaryDirectory() + "rexphone-\(pane.id.suffix(6))-\(Int(Date().timeIntervalSince1970)).png"
      let path = (input["path"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? defaultPath
      guard path.lowercased().hasSuffix(".png") else { return fail("screenshot path must end in .png") }
      pane.saveScreenshot(to: path) { result in
        switch result {
        case .success(let info):
          ok(["blockId": pane.id, "path": info.path, "width": info.width, "height": info.height])
        case .failure(let err):
          fail(err.localizedDescription)
        }
      }
      return

    default:
      reply(404, ["error": "unknown route \(route)"])
    }
  }
}

let app = NSApplication.shared
app.delegate = App.shared
app.setActivationPolicy(.accessory)
app.run()
