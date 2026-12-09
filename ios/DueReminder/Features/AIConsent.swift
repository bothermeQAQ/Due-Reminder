import SwiftUI

/// Asked before any AI processing, and again of anyone who said yes to an earlier notice (the server reports
/// them as undecided). One answer counts on every device.
struct AIConsent<Content: View>: View {
    @Environment(AppModel.self) private var model
    let settings: Settings
    @ViewBuilder var content: () -> Content
    @State private var saving = false
    @State private var error: String?
    @AppStorage private var answered: Bool

    init(settings: Settings, @ViewBuilder content: @escaping () -> Content) {
        self.settings = settings
        self.content = content
        _answered = AppStorage(wrappedValue: false, AINotice.current + ".answered." + settings.user.id)
    }

    var body: some View {
        if settings.capabilities.aiConfigured == true && !settings.user.isDemo &&
            settings.aiDecisionAt == nil && settings.allowAiProcessing != true && !answered {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    // The same header as sign-in and the web.
                    HStack(spacing: 10) {
                        LogoMark(size: 34)
                        Text("Due Reminder").font(.custom("DMSans-Semibold", size: 20, relativeTo: .title3)).tracking(-0.4)
                    }
                    .padding(.top, 18)
                    .padding(.bottom, 14)
                    .accessibilityElement(children: .combine)
                    Text("Use AI to find deadlines?").font(.drTitle).tracking(-0.9).foregroundStyle(DR.ink).accessibilityAddTraits(.isHeader)
                    Text("With your permission, Due Reminder sends syllabus and public course page text, course and term details, and your time zone to a third-party AI service, and adds the deadlines it finds to your tasks.")
                        .font(.drBody).foregroundStyle(DR.ink)
                    Text("Email requires separate permission. You can change your choice in Settings.").font(.drSmall).foregroundStyle(DR.ink2)
                    Link("Privacy policy", destination: model.serverURL.appending(path: "privacy")).font(.drSmall)
                    if let error { Text(error).foregroundStyle(DR.danger) }
                    Button("Allow AI") { Task { await choose(true) } }.buttonStyle(.dr(.primary, full: true))
                    Button("Continue without AI") { Task { await choose(false) } }.buttonStyle(.dr(.secondary, full: true))
                }
                .disabled(saving)
                .padding(24)
                .frame(maxWidth: 520)
            }
        } else { content() }
    }

    private func choose(_ allow: Bool) async {
        guard !saving else { return }
        saving = true
        defer { saving = false }
        do {
            let version = model.api.sessionVersion
            let saved: Settings = try await model.api.patch("/api/settings", ["allowAiProcessing": allow, "aiConsentNotice": AINotice.current])
            guard version == model.api.sessionVersion, saved.user.id == settings.user.id else { return }
            answered = true
            model.settings = saved
        } catch {
            if !allow {
                // Extraction was already off. Remember this choice even on an offline device.
                answered = true
            } else { self.error = model.handle(error) }
        }
    }
}
