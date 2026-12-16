import SwiftUI

/// Settings › Sign-in: email verification, the password, and Apple / Google.
struct SignInMethodsSection: View {
    @Binding var changingPassword: Bool
    @Environment(AppModel.self) private var model
    @State private var loadError: APIError?
    @State private var methods: SignInMethods?
    @State private var providers: AuthProviders?
    @State private var busy: String?
    @State private var confirmRemove: String?

    private static let names = ["apple": "Apple", "google": "Google"]

    var body: some View {
        Section {
            if let methods {
                LabeledContent(methods.schoolEmailVerified == true ? "School email" : "Email") {
                    if methods.emailVerified {
                        Text("Verified").foregroundStyle(DR.leaf)
                    } else if methods.available.email {
                        Button(busy == "verify" ? "Sending…" : "Verify") { Task { await run("verify", "Verification link sent") { try await model.sendVerificationEmail() } } }
                            .disabled(busy != nil)
                    } else {
                        Text("Not verified").foregroundStyle(DR.ink3)
                    }
                }
                if methods.password {
                    Button("Change password") { changingPassword = true }
                } else if methods.available.email {
                    Button("Set a password") { Task { await run("password", "Check your email for a link") { try await model.sendPasswordLink() } } }
                        .disabled(busy != nil)
                }
                ForEach(methods.identities, id: \.self) { identity in
                    HStack(spacing: 12) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(Self.names[identity.provider] ?? identity.provider)
                            Text(identity.isPrivateEmail ? "Hide My Email" : identity.email ?? "")
                                .font(.drSmall).foregroundStyle(DR.ink3)
                                .lineLimit(1).truncationMode(.middle)
                        }
                        Spacer()
                        if busy == identity.provider { ProgressView() } else {
                            Button("Remove") { confirmRemove = identity.provider }
                                .buttonStyle(.borderless)
                                .disabled(busy != nil)
                                // On the button, so the iOS 26 popover points at it.
                                .confirmationDialog("Remove \(Self.names[identity.provider] ?? identity.provider)?", isPresented: Binding(get: { confirmRemove == identity.provider }, set: { if !$0 { confirmRemove = nil } }), titleVisibility: .visible) {
                                    Button("Remove", role: .destructive) {
                                        let provider = identity.provider
                                        Task { await run(provider, "\(Self.names[provider] ?? provider) removed") { try await model.removeSignInMethod(provider) } }
                                    }
                                }
                        }
                    }
                }
                if let providers, let missing = unlinked(methods, providers) {
                    ProviderButtons(providers: missing, link: true, busy: $busy) { message in
                        model.show(message)
                    } onLinked: { provider in
                        model.show("\(Self.names[provider] ?? provider) connected")
                        Task { await reload() }
                    }
                    .listRowInsets(EdgeInsets(top: 10, leading: 16, bottom: 10, trailing: 16))
                }
            } else if let loadError {
                if loadError.status == 404 {
                    Button("Change password") { changingPassword = true }
                } else {
                    Text(loadError.message)
                    Button("Retry") { Task { await reload() } }
                }
            } else {
                ProgressView().frame(maxWidth: .infinity)
            }
        } header: {
            Text("Sign-in")
        }
        .task { await reload() }
    }

    /// The providers this account can still add; nil when there is nothing to show.
    private func unlinked(_ methods: SignInMethods, _ providers: AuthProviders) -> AuthProviders? {
        let has = Set(methods.identities.map(\.provider))
        let appleNative = providers.appleNative && !has.contains("apple")
        let google = providers.google && !has.contains("google") && providers.appleNative
        guard appleNative || google else { return nil }
        return AuthProviders(google: google, apple: providers.apple, appleNative: appleNative, email: providers.email)
    }

    private func reload() async {
        loadError = nil
        async let p = model.authProviders()
        do { methods = try await model.signInMethods() }
        catch { loadError = error as? APIError ?? APIError(status: 0, message: error.localizedDescription) }
        providers = await p
    }

    private func run(_ key: String, _ done: String, _ work: () async throws -> Void) async {
        busy = key
        defer { busy = nil }
        do {
            try await work()
            model.show(done)
            await reload()
        } catch {
            model.show(model.handle(error))
        }
    }
}
