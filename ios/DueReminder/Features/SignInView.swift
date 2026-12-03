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

                VStack(alignment: .leading, spacing: 8) {
                    Text(creating ? "Create your account" : "Sign in").font(.drTitle).tracking(-0.9).foregroundStyle(DR.ink)
                    Text(creating ? "Keep every class deadline in one place, on iPhone and iPad." : "See what’s due across all your classes.")
                        .font(.drBody).foregroundStyle(DR.ink2).fixedSize(horizontal: false, vertical: true)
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
                        TextField("Email", text: $email, prompt: Text(verbatim: "name@school.edu").foregroundStyle(DR.ink3))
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

                VStack(alignment: .leading, spacing: 10) {
                    Divider().overlay(DR.line)
                    Text("Want to look around first? Explore a workspace with made-up courses. It’s cleared after a day.").font(.drSmall).foregroundStyle(DR.ink2).fixedSize(horizontal: false, vertical: true)
                    Button {
                        Task { await run("demo") { try await model.startDemo() } }
                    } label: {
                        HStack { if busy == "demo" { ProgressView() }; Text(busy == "demo" ? "Setting up sample courses…" : "Explore with sample courses") }
                    }
                    .buttonStyle(.dr(.secondary, full: true))
                    .disabled(busy != nil)
                }

                if Self.canChooseServer {
                DisclosureGroup(isExpanded: $showServer) {
                    VStack(alignment: .leading, spacing: 8) {
                        TextField("Server address", text: $server)
                            .textFieldStyle(.dr)
                            .keyboardType(.URL)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                        Text("Enter the web address of your Due Reminder server.")
                            .font(.drMeta).foregroundStyle(DR.ink3).fixedSize(horizontal: false, vertical: true)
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
        .task { model.api.wake() }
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
            error = "Enter your email above, then tap Forgot password."
            focus = .email
            return
        }
        await run("forgot") {
            let _: OK = try await model.api.post("/api/auth/forgot", ["email": address])
            notice = "If there’s an account for \(address), a link to reset the password is on its way. Check your inbox."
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
