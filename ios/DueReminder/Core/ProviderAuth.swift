import AuthenticationServices
import CryptoKit
import Foundation

/// Which sign-in methods the server offers (`/api/auth/providers`). No secrets reach the app.
struct AuthProviders: Decodable {
    let google: Bool
    let apple: Bool
    let appleNative: Bool
    let email: Bool
    var schoolSignup: Bool? = nil

    /// Google appears only next to Sign in with Apple (App Review Guideline 4.8).
    var showsGoogle: Bool { google && appleNative }
    var showsAny: Bool { appleNative }
}

struct SignInMethods: Decodable {
    struct Identity: Decodable, Hashable { let provider: String; let email: String?; let isPrivateEmail: Bool }
    struct Available: Decodable { let google: Bool; let apple: Bool; let appleNative: Bool; let email: Bool }
    let email: String
    let emailVerified: Bool
    let schoolEmailVerified: Bool?
    let password: Bool
    let identities: [Identity]
    let available: Available
}

enum ProviderAuth {
    /// The app keeps this; the server only ever sees its SHA-256 until the hand-off.
    static func verifier() -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        return base64url(Data(bytes))
    }

    static func challenge(_ verifier: String) -> String { base64url(Data(SHA256.hash(data: Data(verifier.utf8)))) }

    static func sha256Hex(_ value: String) -> String { SHA256.hash(data: Data(value.utf8)).map { String(format: "%02x", $0) }.joined() }

    static func base64url(_ data: Data) -> String {
        data.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }

    /// Short messages for the codes the server sends back to the app.
    static func message(_ code: String) -> String {
        switch code {
        case "school_email_required": "Use your school email to create an account."
        case "school_verification_required": "Sign up with your school email, then connect this account in Settings."
        case "inbox_required": "Sign up by email, then connect this account in Settings."
        case "primary_email_required": "Use your primary email without a + tag."
        case "invalid_email": "Use a valid email address."
        case "account_exists": "Sign in to the existing account, then connect this method in Settings."
        case "identity_in_use": "That account already signs in to a different Due Reminder account."
        case "provider_linked": "A different account from this provider is already connected. Remove it first."
        case "email_unverified": "Verify your email first."
        case "unverified_email": "That account’s email address isn’t verified."
        case "email_missing": "No email address was shared. Try again and share your email."
        case "unavailable": "This sign-in method isn’t available."
        case "rate_limited": "Too many attempts. Try again in a few minutes."
        default: "Sign-in didn’t complete. Try again."
        }
    }

    static let callbackScheme = "duereminder"
}

extension AppModel {
    func authProviders() async -> AuthProviders? {
        try? await api.get("/api/auth/providers", cache: false)
    }

    private struct Nonce: Decodable { let nonce: String }

    /// A single-use nonce from the server; the Apple request carries its SHA-256.
    func appleNonce() async throws -> String {
        try await api.post("/api/auth/apple/nonce", as: Nonce.self).nonce
    }

    /// Sends Apple's credential to the server, which verifies it with Apple. `link` adds Apple to this account.
    func signInWithApple(_ credential: ASAuthorizationAppleIDCredential, nonce: String, link: Bool) async throws {
        guard let tokenData = credential.identityToken, let token = String(data: tokenData, encoding: .utf8),
              let codeData = credential.authorizationCode, let code = String(data: codeData, encoding: .utf8)
        else { throw APIError(status: 0, message: ProviderAuth.message("failed")) }
        var body: [String: Any?] = ["identityToken": token, "authorizationCode": code, "nonce": nonce, "mode": link ? "link" : "login", "timezone": TimeZone.current.identifier]
        // Apple shares the name only the first time.
        if let parts = credential.fullName {
            let name = PersonNameComponentsFormatter().string(from: parts).trimmingCharacters(in: .whitespaces)
            if !name.isEmpty { body["name"] = name }
        }
        let _: OK = try await api.post("/api/auth/apple/native", body)
        if !link { try await didSignIn() }
    }

    /// Google runs in the system's sign-in sheet against the server, which hands back a one-time code
    /// that only this app (holding the verifier) can exchange.
    func signInWithGoogle(link: Bool, authenticate: (URL) async throws -> URL) async throws {
        let verifier = ProviderAuth.verifier()
        var start = URLComponents(url: api.baseURL.appending(path: "api/auth/google/start"), resolvingAgainstBaseURL: false)!
        start.queryItems = [
            URLQueryItem(name: "client", value: "ios"),
            URLQueryItem(name: "mode", value: link ? "link" : "login"),
            URLQueryItem(name: "challenge", value: ProviderAuth.challenge(verifier)),
        ]
        guard let url = start.url else { throw APIError(status: 0, message: ProviderAuth.message("failed")) }
        let callback: URL
        do {
            callback = try await authenticate(url)
        } catch let e as ASWebAuthenticationSessionError where e.code == .canceledLogin {
            throw CancellationError()
        }
        let items = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems ?? []
        if let code = items.first(where: { $0.name == "error" })?.value {
            if code == "cancelled" { throw CancellationError() }
            throw APIError(status: 400, message: ProviderAuth.message(code))
        }
        guard let code = items.first(where: { $0.name == "code" })?.value else { throw APIError(status: 0, message: ProviderAuth.message("failed")) }
        let _: OK = try await api.post("/api/auth/handoff", ["code": code, "verifier": verifier])
        if !link { try await didSignIn() }
    }

    func signInMethods() async throws -> SignInMethods {
        try await api.get("/api/account/sign-in-methods", cache: false)
    }

    func removeSignInMethod(_ provider: String) async throws {
        let _: OK = try await api.delete("/api/account/sign-in-methods/\(provider)")
    }

    func sendVerificationEmail() async throws {
        let _: OK = try await api.post("/api/auth/verify/resend")
    }

    /// Accounts without a password get one through the emailed reset link.
    func sendPasswordLink() async throws {
        guard let email = me?.email else { return }
        let _: OK = try await api.post("/api/auth/forgot", ["email": email])
    }
}
