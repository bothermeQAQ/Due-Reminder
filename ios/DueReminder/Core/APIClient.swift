import CryptoKit
import Foundation
import Security

/// The session token lives in the Keychain, never in UserDefaults or files.
enum Keychain {
    private static let service = "app.duereminder.ios.session"

    static func read(_ account: String) -> String? {
        let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account, kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne]
        var out: AnyObject?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    static func write(_ account: String, _ value: String?) {
        let base: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account]
        SecItemDelete(base as CFDictionary)
        guard let value else { return }
        var add = base
        add[kSecValueData as String] = Data(value.utf8)
        // Readable after the first unlock, so background refresh can update reminders; never synced off the device.
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(add as CFDictionary, nil)
    }
}

struct APIError: LocalizedError {
    let status: Int
    let message: String
    var errorDescription: String? { message }
    var isUnauthenticated: Bool { status == 401 }
    /// The server couldn't be reached at all (no network, server down).
    var isOffline: Bool { status == 0 && offline }
    var offline = false
}

/// Talks to the same JSON API as the web app. The server is chosen at sign-in.
final class APIClient: @unchecked Sendable {
    /// The build's server (Info.plist `DRServerURL`, from the `DR_SERVER_URL` build setting).
    static let defaultServer: String = {
        let configured = (Bundle.main.object(forInfoDictionaryKey: "DRServerURL") as? String)?.trimmingCharacters(in: .whitespaces) ?? ""
        return configured.isEmpty || configured.hasPrefix("$(") ? "http://127.0.0.1:3000" : configured
    }()
    /// A build with no server address set (a Release build before DR_SERVER_URL is filled in).
    static let serverUnconfigured: Bool = {
        let configured = (Bundle.main.object(forInfoDictionaryKey: "DRServerURL") as? String)?.trimmingCharacters(in: .whitespaces) ?? ""
        return configured.isEmpty || configured.hasPrefix("$(")
    }()
    private static let cookieName = "dr_session"

    /// Requests that make the server fetch or read something slow (OCR of a scanned PDF, a big feed).
    static let slow: TimeInterval = 180

    private let lock = NSLock()
    private var _baseURL: URL
    private var _token: String?
    private var epoch: UInt64 = 0
    var sessionVersion: UInt64 { lock.withLock { epoch } }
    private let session: URLSession
    private let cache = ResponseCache()

    /// Told whether the last read came from the network (false) or the saved copy (true).
    var onSessionExpired: (@MainActor () -> Void)?
    var onOfflineChange: (@MainActor (Bool) -> Void)?

    init() {
        let saved = UserDefaults.standard.string(forKey: "server") ?? Self.defaultServer
        _baseURL = Self.serverAddress(saved) ?? URL(string: Self.defaultServer)!
        let config = URLSessionConfiguration.ephemeral
        // Cookies are handled by hand so the session token only lives in the Keychain.
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        // The hosted preview can take about a minute to wake on the first request.
        config.timeoutIntervalForRequest = 90
        config.waitsForConnectivity = false
        session = URLSession(configuration: config)
        let account = Self.cookieName + "@" + _baseURL.absoluteString
        _token = Keychain.read(account)
        if let legacy = Keychain.read(Self.cookieName) {
            if _token == nil, UserDefaults.standard.string(forKey: "server") == _baseURL.absoluteString {
                _token = legacy
                Keychain.write(account, legacy)
            }
            Keychain.write(Self.cookieName, nil)
            cache.clear()
        }
    }

    var baseURL: URL { lock.withLock { _baseURL } }
    private var token: String? { lock.withLock { _token } }
    var isSignedIn: Bool { token != nil }

    /// "127.0.0.1:3000" or "duereminder.example.edu".
    var serverLabel: String { [baseURL.host(), baseURL.port.map(String.init)].compactMap { $0 }.joined(separator: ":") }

    private static func serverAddress(_ address: String) -> URL? {
        guard let url = URL(string: address), let host = url.host, !host.isEmpty,
              let scheme = url.scheme?.lowercased(), ["http", "https"].contains(scheme),
              url.user == nil, url.password == nil, url.query == nil, url.fragment == nil else { return nil }
        #if !DEBUG && !targetEnvironment(simulator)
        guard scheme == "https", !["localhost", "127.0.0.1", "::1", "[::1]"].contains(host.lowercased()) else { return nil }
        #endif
        return url
    }

    func setServer(_ raw: String, persist: Bool = true) throws {
        var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        while s.hasSuffix("/") { s.removeLast() }
        guard let url = Self.serverAddress(s) else {
            throw APIError(status: 0, message: "Enter the server address, for example https://duereminder.example.edu")
        }
        lock.withLock {
            if _baseURL != url {
                clearSessionLocked()
                _baseURL = url
            }
        }
        if persist { UserDefaults.standard.set(s, forKey: "server") }
    }

    func signOutLocally() {
        lock.withLock { clearSessionLocked() }
    }

    private func clearSessionLocked() {
        epoch &+= 1
        _token = nil
        Keychain.write(Self.cookieName + "@" + _baseURL.absoluteString, nil)
        cache.clear()
    }

    /// `cache: false` keeps a response (such as a full data export) out of the offline copy.
    func get<T: Decodable>(_ path: String, cache: Bool = true, as: T.Type = T.self) async throws -> T {
        try await send(path, method: "GET", body: nil, cacheable: cache)
    }

    /// Nudges a hosted server that sleeps when idle, so it is awake by the time someone signs in.
    func wake() {
        let url = baseURL.appending(path: "api/health")
        var req = URLRequest(url: url)
        req.timeoutInterval = 90
        session.dataTask(with: req).resume()
    }

    func post<T: Decodable>(_ path: String, _ json: [String: Any?] = [:], timeout: TimeInterval? = nil, as: T.Type = T.self) async throws -> T {
        try await send(path, method: "POST", body: try encode(json), timeout: timeout)
    }

    func patch<T: Decodable>(_ path: String, _ json: [String: Any?], as: T.Type = T.self) async throws -> T {
        try await send(path, method: "PATCH", body: try encode(json))
    }

    func delete<T: Decodable>(_ path: String, as: T.Type = T.self) async throws -> T {
        try await send(path, method: "DELETE", body: nil)
    }

    /// Multipart upload, as the web import panel sends it.
    func upload<T: Decodable>(_ path: String, files: [(name: String, data: Data, type: String)], fields: [String: String], as: T.Type = T.self) async throws -> T {
        let boundary = "dr-\(UUID().uuidString)"
        var body = Data()
        func add(_ s: String) { body.append(Data(s.utf8)) }
        for (k, v) in fields {
            add("--\(boundary)\r\nContent-Disposition: form-data; name=\"\(k)\"\r\n\r\n\(v)\r\n")
        }
        for f in files {
            let safe = f.name.replacingOccurrences(of: "\"", with: "").replacingOccurrences(of: "\r", with: "").replacingOccurrences(of: "\n", with: "")
            add("--\(boundary)\r\nContent-Disposition: form-data; name=\"files\"; filename=\"\(safe)\"\r\nContent-Type: \(f.type)\r\n\r\n")
            body.append(f.data)
            add("\r\n")
        }
        add("--\(boundary)--\r\n")
        return try await send(path, method: "POST", body: body, contentType: "multipart/form-data; boundary=\(boundary)", timeout: Self.slow)
    }

    private func encode(_ json: [String: Any?]) throws -> Data {
        let clean = json.mapValues { $0 ?? NSNull() }
        return try JSONSerialization.data(withJSONObject: clean)
    }

    private func send<T: Decodable>(_ path: String, method: String, body: Data?, contentType: String = "application/json", timeout: TimeInterval? = nil, cacheable: Bool = true) async throws -> T {
        let (base, token, version) = lock.withLock { (_baseURL, _token, epoch) }
        guard let url = URL(string: path, relativeTo: base) else { throw APIError(status: 0, message: "Bad address.") }
        var req = URLRequest(url: url)
        req.httpMethod = method
        if let timeout { req.timeoutInterval = timeout }
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        if let body {
            req.httpBody = body
            req.setValue(contentType, forHTTPHeaderField: "Content-Type")
        }
        if let token { req.setValue("\(Self.cookieName)=\(token)", forHTTPHeaderField: "Cookie") }
        let cacheKey = method == "GET" && cacheable ? token.map { "\(base.absoluteString)|\($0)|\(path)" } : nil

        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: req)
        } catch let e as URLError {
            if sessionVersion != version || e.code == .cancelled { throw CancellationError() }
            // Offline: show the last copy of this page, if there is one.
            if let cacheKey, let saved = cache.read(cacheKey), let value = try? JSONDecoder().decode(T.self, from: saved) {
                await notifyOffline(true)
                guard sessionVersion == version else { throw CancellationError() }
                return value
            }
            let message = e.code == .timedOut
                ? "Due Reminder took too long to answer. Try again."
                : "Can’t reach Due Reminder. Check your connection and try again."
            throw APIError(status: 0, message: message, offline: true)
        }
        guard let http = response as? HTTPURLResponse else { throw APIError(status: 0, message: "No response.") }
        let updatedVersion = try lock.withLock {
            guard epoch == version else { throw CancellationError() }
            if http.statusCode == 401, token != nil {
                clearSessionLocked()
            } else if (200..<300).contains(http.statusCode) {
                captureSessionLocked(http, url: url)
            }
            return epoch
        }
        await notifyOffline(false)
        guard sessionVersion == updatedVersion else { throw CancellationError() }
        guard (200..<300).contains(http.statusCode) else {
            if http.statusCode == 401, token != nil {
                await MainActor.run {
                    if self.sessionVersion == updatedVersion { self.onSessionExpired?() }
                }
            }
            let message = (try? JSONDecoder().decode(ErrorBody.self, from: data))?.error ?? "Something went wrong (\(http.statusCode))."
            throw APIError(status: http.statusCode, message: message)
        }
        if T.self == OK.self { return OK() as! T }
        do {
            let value = try JSONDecoder().decode(T.self, from: data)
            try lock.withLock {
                guard epoch == updatedVersion else { throw CancellationError() }
                if let cacheKey { cache.write(cacheKey, data) }
            }
            return value
        } catch is CancellationError { throw CancellationError() } catch {
            #if DEBUG
            print("[api] decode \(T.self) from \(path) failed:", error)
            #endif
            throw APIError(status: 0, message: "Due Reminder sent something this version of the app can’t read. Check for an app update.")
        }
    }

    private func notifyOffline(_ offline: Bool) async {
        if let onOfflineChange { await onOfflineChange(offline) }
    }

    /// Sign-in, sign-up and the demo set the session cookie; sign-out clears it.
    private func captureSessionLocked(_ http: HTTPURLResponse, url: URL) {
        let headers = http.allHeaderFields.reduce(into: [String: String]()) { out, kv in
            if let k = kv.key as? String, let v = kv.value as? String { out[k] = v }
        }
        guard headers.keys.contains(where: { $0.lowercased() == "set-cookie" }) else { return }
        for cookie in HTTPCookie.cookies(withResponseHeaderFields: headers, for: url) where cookie.name == Self.cookieName {
            if cookie.value.isEmpty || (cookie.expiresDate.map { $0 < Date() } ?? false) {
                clearSessionLocked()
            } else if cookie.value != _token {
                epoch &+= 1
                _token = cookie.value
                Keychain.write(Self.cookieName + "@" + _baseURL.absoluteString, cookie.value)
            }
        }
    }

    private struct ErrorBody: Decodable { let error: String }
}

/// The last response of each page, so the app opens with your tasks when there's no connection.
/// Files are encrypted by iOS while the phone is locked after a restart, live in Caches (not backed up),
/// and are deleted on sign-out.
final class ResponseCache: @unchecked Sendable {
    private let dir: URL? = {
        guard let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first else { return nil }
        let d = caches.appending(path: "api", directoryHint: .isDirectory)
        try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        return d
    }()

    private func file(_ key: String) -> URL? {
        let name = SHA256.hash(data: Data(key.utf8)).map { String(format: "%02x", $0) }.joined()
        return dir?.appending(path: "\(name).json")
    }

    func read(_ key: String) -> Data? {
        file(key).flatMap { try? Data(contentsOf: $0) }
    }

    func write(_ key: String, _ data: Data) {
        guard let url = file(key) else { return }
        try? data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    func clear() {
        guard let dir else { return }
        for f in (try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)) ?? [] {
            try? FileManager.default.removeItem(at: f)
        }
    }
}
