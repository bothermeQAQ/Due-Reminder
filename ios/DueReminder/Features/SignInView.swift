import SwiftUI

struct SignInView: View {
    @Environment(AppModel.self) private var model
    @State private var creating = false
    @State private var email = ""
    @State private var password = ""
    @State private var name = ""
    @State private var server = ""
    @State private var busy: String?
    @State private var error: String?
    @State private var notice: String?
    @State private var providers: AuthProviders?
    /// Open when this build has no server address, so the first screen says where to connect.
    @State private var showServer = APIClient.serverUnconfigured && UserDefaults.standard.string(forKey: "server") == nil
    @Environment(\.dynamicTypeSize) private var typeSize
    @FocusState private var focus: Field?

    private enum Field { case name, email, password }

    /// Release builds talk to the server they were built for; picking another is for development.
    static var canChooseServer: Bool {
        #if DEBUG
        return true
        #else
        return APIClient.serverUnconfigured
        #endif
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                HStack(spacing: 10) {
                    LogoMark(size: 34)
                    Text("Due Reminder").font(.custom("DMSans-Semibold", size: 20, relativeTo: .title3)).tracking(-0.4)
                }
                .padding(.top, 18)
                .padding(.bottom, 14)

                Text(creating ? "Create your account" : "Sign in").font(.drTitle).tracking(-0.9).foregroundStyle(DR.ink)

                if let providers, providers.showsAny {
                    VStack(spacing: 14) {
                        ProviderButtons(providers: providers, busy: $busy) { message in
                            notice = nil
                            error = message
                        }
                        HStack(spacing: 12) {
                            Rectangle().fill(DR.line).frame(height: 1)
                            Text("or").font(.drSmall).foregroundStyle(DR.ink3)
                            Rectangle().fill(DR.line).frame(height: 1)
                        }
                        .accessibilityHidden(true)
                    }
                }

                VStack(spacing: 12) {
                    if creating {
                        field("Name (optional)") {
                            TextField("Name (optional)", text: $name, prompt: Text(""))
                                .textContentType(.name)
                                .focused($focus, equals: .name)
                                .submitLabel(.next)
                                .onSubmit { focus = .email }
                        }
                    }
                    field("Email") {
                        TextField("Email", text: $email, prompt: Text(""))
                            .textContentType(.username)
                            .keyboardType(.emailAddress)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .focused($focus, equals: .email)
                            .submitLabel(.next)
                            .onSubmit { focus = .password }
                    }
                    field("Password") {
                        SecureField(creating ? "Password (at least 10 characters)" : "Password", text: $password, prompt: Text(creating ? "At least 10 characters" : ""))
                            .textContentType(creating ? .newPassword : .password)
                            .focused($focus, equals: .password)
                            .submitLabel(.go)
                            .onSubmit { Task { await submit() } }
                    }
                }
                .textFieldStyle(.dr)

                if let error {
                    Text(error).font(.drSmall).foregroundStyle(DR.danger).fixedSize(horizontal: false, vertical: true)
                }
                if let notice {
                    Text(notice).font(.drSmall).foregroundStyle(DR.leaf).fixedSize(horizontal: false, vertical: true)
                }

                Button { Task { await submit() } } label: {
                    HStack { if busy == "account" { ProgressView().tint(DR.actionInk) }; Text(creating ? "Create account" : "Sign in") }
                }
                .buttonStyle(.dr(.primary, full: true))
                .disabled(busy != nil || email.isEmpty || password.isEmpty)

                if !creating {
                    Button("Try the demo") {
                        Task { await run("demo") { try await model.startDemo() } }
                    }
                    .buttonStyle(.dr(.secondary, full: true))
                    .disabled(busy != nil)
                }

                let links = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading)) : AnyLayout(HStackLayout())
                links {
                    Button(creating ? "I already have an account" : "Create an account") {
                        withAnimation { creating.toggle(); error = nil; notice = nil }
                    }
                    .frame(minHeight: 44)
                    if !creating {
                        if !typeSize.isAccessibilitySize { Spacer() }
                        Button("Forgot password?") { Task { await forgot() } }
                            .frame(minHeight: 44)
                            .disabled(busy != nil)
                    }
                }
                .buttonStyle(.plain)
                .font(.drSmall.weight(.medium))
                .foregroundStyle(DR.accentText)
                .frame(maxWidth: .infinity, alignment: .leading)

                if Self.canChooseServer {
                DisclosureGroup(isExpanded: $showServer) {
                    VStack(alignment: .leading, spacing: 8) {
                        TextField("Server address", text: $server)
                            .textFieldStyle(.dr)
                            .keyboardType(.URL)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                    }
                    .padding(.top, 8)
                } label: {
                    Text("Server · \(model.api.serverLabel)").font(.drSmall).foregroundStyle(DR.ink2)
                }
                .tint(DR.ink3)
                }

                Link("Privacy policy", destination: model.serverURL.appending(path: "privacy"))
                    .font(.drMeta)
                    .foregroundStyle(DR.ink3)
            }
            .padding(.horizontal, 20)
            .padding(.bottom, 32)
            .frame(maxWidth: 480)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .task(id: model.api.serverLabel) {
            model.api.wake()
            providers = await model.authProviders()
        }
        .background(DR.bg)
        .onAppear { if server.isEmpty { server = model.serverURL.absoluteString } }
    }

    private func field<Content: View>(_ label: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(label).font(.drSmall.weight(.medium)).foregroundStyle(DR.ink2).accessibilityHidden(true)
            content().accessibilityLabel(label)
        }
    }

    private func submit() async {
        guard !email.isEmpty, !password.isEmpty else { return }
        await run("account") {
            if creating { try await model.signUp(email: email.trimmingCharacters(in: .whitespaces), password: password, name: name) }
            else { try await model.signIn(email: email.trimmingCharacters(in: .whitespaces), password: password) }
        }
    }

    private func forgot() async {
        let address = email.trimmingCharacters(in: .whitespaces)
        guard address.contains("@") else {
            error = "Enter your email first."
            focus = .email
            return
        }
        await run("forgot") {
            let _: OK = try await model.api.post("/api/auth/forgot", ["email": address])
            notice = "If an account exists for \(address), a reset link is on its way."
        }
    }

    private func run(_ what: String, _ work: () async throws -> Void) async {
        busy = what
        error = nil
        notice = nil
        defer { busy = nil }
        do {
            try model.api.setServer(server)
            try await work()
        } catch {
            self.error = error.localizedDescription
        }
    }
}
