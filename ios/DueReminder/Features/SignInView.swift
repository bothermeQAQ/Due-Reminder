import SwiftUI

struct SignInView: View {
    @Environment(AppModel.self) private var model
    @State private var creating = false
    @State private var email = ""
    @State private var password = ""
    @State private var verifying = false
    @State private var resendIn = 0
    @State private var resendAt: Date?
    @State private var code = ""
    @State private var name = ""
    @State private var busy: String?
    @State private var error: String?
    @State private var notice: String?
    @State private var providers: AuthProviders?
    @Environment(\.dynamicTypeSize) private var typeSize
    @FocusState private var focus: Field?

    private enum Field { case name, email, password, code }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                HStack(spacing: 10) {
                    LogoMark(size: 34)
                    Text("Due Reminder").font(.custom("DMSans-Semibold", size: 20, relativeTo: .title3)).tracking(-0.4)
                }
                .padding(.top, 18)
                .padding(.bottom, 14)

                Text(verifying ? "Verify your email" : creating ? "Create your account" : "Sign in").font(.drTitle).tracking(-0.9).foregroundStyle(DR.ink)

                if let providers, providers.showsAny, !verifying, !creating || providers.schoolSignup != true {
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

                if creating && providers?.email == false && !verifying {
                    Text("Email signup is temporarily unavailable.").font(.drSmall)
                } else {
                    accountForm
                }

                let links = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading)) : AnyLayout(HStackLayout())
                links {
                    if verifying {
                        Button("Change email") { verifying = false; code = ""; notice = nil; error = nil }
                        Spacer()
                        Button(resendIn > 0 ? "Resend in \(resendIn)s" : "Resend code") { Task { await submit(resend: true) } }
                            .disabled(resendIn > 0)
                    } else {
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
                }
                .disabled(busy != nil)
                .buttonStyle(.plain)
                .font(.drSmall.weight(.medium))
                .foregroundStyle(DR.accentText)
                .frame(maxWidth: .infinity, alignment: .leading)

                Link("Privacy policy", destination: model.serverURL.appending(path: "privacy"))
                    .font(.drMeta)
                    .foregroundStyle(DR.ink3)
            }
            .padding(.horizontal, 20)
            .padding(.bottom, 32)
            .frame(maxWidth: 480)
            .frame(maxWidth: .infinity)
        }
        .task(id: resendAt) {
            guard let resendAt else { return }
            // App suspension while checking Mail still counts toward the wait.
            while !Task.isCancelled {
                resendIn = max(0, Int(resendAt.timeIntervalSinceNow.rounded(.up)))
                guard resendIn > 0 else { return }
                do { try await Task.sleep(for: .seconds(1)) } catch { return }
            }
        }
        .scrollDismissesKeyboard(.interactively)
        .task(id: model.api.serverLabel) {
            model.api.wake()
            providers = await model.authProviders()
        }
        .background(DR.bg)
    }

    @ViewBuilder private var accountForm: some View {
        VStack(spacing: 12) {
            if verifying {
                Text("Enter the six-digit code sent to \(email).").font(.drSmall)
                field("Verification code") {
                    TextField("Verification code", text: $code)
                        .textContentType(.oneTimeCode)
                        .keyboardType(.numberPad)
                        .onChange(of: code) { _, value in
                            code = String(value.filter { $0.isASCII && $0.isNumber }.prefix(6))
                        }
                        .focused($focus, equals: .code)
                }
            } else {
                if creating {
                    field("Name (optional)") {
                        TextField("Name (optional)", text: $name, prompt: Text(""))
                            .textContentType(.name)
                            .focused($focus, equals: .name)
                            .submitLabel(.next)
                            .onSubmit { focus = .email }
                    }
                }
                field(creating && providers?.schoolSignup == true ? "School email" : "Email") {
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
        }
        .disabled(busy != nil)
        .textFieldStyle(.dr)

        if let error {
            Text(error).font(.drSmall).foregroundStyle(DR.danger).fixedSize(horizontal: false, vertical: true)
        }
        if let notice {
            Text(notice).font(.drSmall).foregroundStyle(DR.leaf).fixedSize(horizontal: false, vertical: true)
        }

        Button { Task { await submit() } } label: {
            HStack { if busy == "account" { ProgressView().tint(DR.actionInk) }; Text(verifying ? "Verify and create account" : creating ? "Create account" : "Sign in") }
        }
        .buttonStyle(.dr(.primary, full: true))
        .disabled(busy != nil || email.isEmpty || password.isEmpty || (verifying && code.count != 6))
    }

    private func field<Content: View>(_ label: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(label).font(.drSmall.weight(.medium)).foregroundStyle(DR.ink2).accessibilityHidden(true)
            content().accessibilityLabel(label)
        }
    }

    private func submit(resend: Bool = false) async {
        guard busy == nil, !email.isEmpty, !password.isEmpty else { return }
        await run("account") {
            if creating {
                let signedIn = try await model.signUp(email: email.trimmingCharacters(in: .whitespaces), password: password, name: name, code: verifying && !resend ? code : nil)
                if !signedIn {
                    resendAt = Date(timeIntervalSinceNow: 60)
                    resendIn = 60
                    verifying = true
                    focus = .code
                    code = ""
                    if resend { notice = "New code sent." }
                }
            }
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
            try await work()
        } catch {
            self.error = error.localizedDescription
        }
    }
}
