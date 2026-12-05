import AuthenticationServices
import SwiftUI

/// "Continue with Apple" (the system button) and "Continue with Google" (Google's branding: the
/// four-color G on white, or on #131314 in dark mode). Used to sign in, or with `link` to add a method.
struct ProviderButtons: View {
    let providers: AuthProviders
    var link = false
    /// Set while a provider round trip is running, so the caller can disable its other controls.
    @Binding var busy: String?
    let onError: (String) -> Void
    var onLinked: (String) -> Void = { _ in }

    @Environment(AppModel.self) private var model
    @Environment(\.webAuthenticationSession) private var webAuthenticationSession
    @Environment(\.colorScheme) private var colorScheme
    @State private var nonce: String?

    var body: some View {
        VStack(spacing: 10) {
            if providers.appleNative {
                SignInWithAppleButton(.continue) { request in
                    request.requestedScopes = [.fullName, .email]
                    if let nonce { request.nonce = ProviderAuth.sha256Hex(nonce) }
                } onCompletion: { result in
                    Task { await finishApple(result) }
                }
                .signInWithAppleButtonStyle(colorScheme == .dark ? .white : .black)
                // The system button keeps the style it was created with; rebuild it when the scheme changes.
                .id(colorScheme)
                .frame(height: 48)
                .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                .disabled(busy != nil || nonce == nil)
            }
            // On the sign-in screen Google only appears next to Apple (Guideline 4.8).
            if link ? providers.google : providers.showsGoogle {
                Button { Task { await google() } } label: {
                    HStack(spacing: 10) {
                        if busy == "google" { ProgressView() } else { Image("GoogleG").resizable().frame(width: 18, height: 18) }
                        Text("Continue with Google").font(.system(size: 17, weight: .medium))
                    }
                    .frame(maxWidth: .infinity, minHeight: 48)
                    .foregroundStyle(colorScheme == .dark ? Color(red: 0.89, green: 0.89, blue: 0.89) : Color(red: 0.12, green: 0.12, blue: 0.12))
                    .background(colorScheme == .dark ? Color(red: 0.075, green: 0.075, blue: 0.078) : .white, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(colorScheme == .dark ? Color(red: 0.56, green: 0.57, blue: 0.56) : Color(red: 0.45, green: 0.47, blue: 0.46), lineWidth: 1))
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(busy != nil)
            }
        }
        // Nonces are single-use and expire after 10 minutes; keep a fresh one ready for the system button.
        .task {
            guard providers.appleNative else { return }
            while !Task.isCancelled {
                nonce = try? await model.appleNonce()
                try? await Task.sleep(for: .seconds(nonce == nil ? 10 : 480))
            }
        }
    }

    private func finishApple(_ result: Result<ASAuthorization, Error>) async {
        let used = nonce
        nonce = nil
        // Each nonce works once; fetch the next for another attempt.
        defer { Task { nonce = try? await model.appleNonce() } }
        switch result {
        case .success(let auth):
            guard let credential = auth.credential as? ASAuthorizationAppleIDCredential, let used else {
                onError(ProviderAuth.message("failed"))
                return
            }
            busy = "apple"
            defer { busy = nil }
            do {
                try await model.signInWithApple(credential, nonce: used, link: link)
                if link { onLinked("apple") }
            } catch is CancellationError {
            } catch {
                onError(model.handle(error))
            }
        case .failure(let error):
            if (error as? ASAuthorizationError)?.code == .canceled { return }
            onError(ProviderAuth.message("failed"))
        }
    }

    private func google() async {
        busy = "google"
        defer { busy = nil }
        do {
            try await model.signInWithGoogle(link: link) { url in
                try await webAuthenticationSession.authenticate(using: url, callbackURLScheme: ProviderAuth.callbackScheme, preferredBrowserSession: .ephemeral)
            }
            if link { onLinked("google") }
        } catch is CancellationError {
        } catch {
            onError(model.handle(error))
        }
    }
}
