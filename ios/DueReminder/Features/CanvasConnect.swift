import SwiftUI

/// Connect Canvas with the private Calendar Feed link, in three steps: open your school's Canvas
/// Calendar (found by school name), copy the feed link there, paste it here. Used in setup and in
/// Sources. The link goes straight to the server, which stores it encrypted.
struct CanvasConnectSections: View {
    @Environment(AppModel.self) private var model
    @Environment(\.openURL) private var openURL
    var onConnected: () -> Void = {}

    @State private var domain: String?
    @State private var choosing = false
    @State private var found: [CanvasSchool]?
    @State private var finding = false
    @State private var query = ""
    @State private var manual = ""
    @State private var url = ""
    @State private var busy = false
    @State private var error: String?
    @State private var findError: String?

    private var feedLooksRight: Bool { url.contains("/feeds/calendars/") || url.lowercased().hasSuffix(".ics") }

    var body: some View {
        Section {
            if let domain, !choosing {
                Button { open(domain) } label: {
                    HStack(spacing: 12) {
                        Image(systemName: "calendar").font(.body.weight(.semibold))
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Open Canvas Calendar").font(.drBody.weight(.semibold))
                            Text(verbatim: "\(domain)/calendar").font(.drMeta).foregroundStyle(DR.ink3).lineLimit(1).truncationMode(.middle)
                        }
                        Spacer()
                        Image(systemName: "arrow.up.right").font(.caption.weight(.bold))
                    }
                    .foregroundStyle(DR.accentText)
                }
                Button("Use a different Canvas address") { choosing = true; found = nil; Task { await find("") } }
                    .font(.drSmall)
            } else {
                if finding {
                    HStack(spacing: 10) { ProgressView(); Text("Looking up your school’s Canvas…").font(.drSmall).foregroundStyle(DR.ink2) }
                }
                ForEach(found ?? []) { r in
                    Button { Task { await choose(r.domain) } } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(r.name).font(.drBody).foregroundStyle(DR.ink)
                            Text(r.domain).font(.drMeta).foregroundStyle(DR.ink3)
                        }
                    }
                }
                if let found, found.isEmpty, !finding {
                    Text("No Canvas found for that name. Search another name or type your Canvas address.").font(.drSmall).foregroundStyle(DR.ink2)
                }
                if let findError { Text(findError).font(.drSmall).foregroundStyle(DR.danger) }
                TextField("Search for your school", text: $query)
                    .autocorrectionDisabled()
                    .submitLabel(.search)
                    .onSubmit { Task { await find(query) } }
                TextField("Or your Canvas address, like canvas.school.edu", text: $manual)
                    .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                    .submitLabel(.go)
                    .onSubmit { Task { await choose(manual) } }
            }
        } header: {
            Text("1. Open your Canvas calendar")
        } footer: {
            Text(domain != nil && !choosing
                 ? "Opens in Safari. Sign in to Canvas the way you usually do."
                 : (found?.isEmpty == false ? "Pick your school’s Canvas." : "Find your school, or type the address you use for Canvas."))
        }

        Section {
            Group {
                Label("Scroll to the bottom of the calendar and tap **Calendar Feed**.", systemImage: "calendar.badge.plus")
                Label("Copy the link it shows. It ends in **.ics**.", systemImage: "doc.on.doc")
                Label("Come back to Due Reminder and paste it below.", systemImage: "arrow.uturn.backward")
            }
            .font(.drSmall)
            .foregroundStyle(DR.ink2)
        } header: {
            Text("2. Copy your Calendar Feed link")
        }

        Section {
            TextField(text: $url, prompt: Text(verbatim: "https://…/feeds/calendars/user_….ics"), axis: .vertical) { Text("Calendar Feed link") }
                .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                .textContentType(.URL)
                .lineLimit(1...3)
                .font(.drSmall)
            HStack(spacing: 10) {
                PasteButton(payloadType: String.self) { strings in
                    guard let s = strings.first?.trimmingCharacters(in: .whitespacesAndNewlines) else { return }
                    Task { @MainActor in
                        url = s
                        if feedLooksRight { await connect() }
                    }
                }
                .buttonBorderShape(.capsule)
                .labelStyle(.titleAndIcon)
                .tint(DR.accent)
                Spacer()
                if busy { ProgressView() } else {
                    Button("Connect") { Task { await connect() } }
                        .buttonStyle(.drPrimary)
                        .disabled(url.trimmingCharacters(in: .whitespaces).count < 10)
                }
            }
            if busy { Text("Connecting and reading your calendar…").font(.drSmall).foregroundStyle(DR.ink2) }
            if let error { Text(error).font(.drSmall).foregroundStyle(DR.danger) }
        } header: {
            Text("3. Paste it here")
        } footer: {
            Text("The link is private: Due Reminder stores it encrypted and only ever shows a shortened version. No password or school approval is needed.")
        }
        .task {
            if domain == nil { domain = model.settings?.canvasDomain }
            if domain == nil, found == nil { await find("") }
        }
    }

    private func open(_ host: String) {
        guard let u = URL(string: "https://\(host)/calendar") else { return }
        openURL(u)
    }

    private func find(_ q: String) async {
        let term = q.trimmingCharacters(in: .whitespacesAndNewlines)
        // With no school saved and nothing typed there's nothing to search for yet.
        if term.isEmpty && model.settings?.schoolId == nil { return }
        finding = true
        findError = nil
        defer { finding = false }
        do {
            let r: CanvasSchoolList = try await model.api.get("/api/integrations/canvas/find?q=\(queryValue(term))", cache: false)
            found = r.results
        } catch is CancellationError {
        } catch {
            findError = "Couldn’t look up Canvas schools right now. Type your Canvas address instead."
        }
    }

    private func choose(_ address: String) async {
        let a = address.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !a.isEmpty else { return }
        do {
            let s = try await model.saveSettings(["canvasDomain": a])
            domain = s.canvasDomain
            choosing = false
            manual = ""
            if let d = s.canvasDomain { open(d) }
        } catch { findError = model.handle(error) }
    }

    private func connect() async {
        let link = url.trimmingCharacters(in: .whitespacesAndNewlines)
        guard link.count >= 10, !busy else { return }
        busy = true
        error = nil
        defer { busy = false }
        do {
            let _: OK = try await model.api.post("/api/integrations/canvas-ics", ["url": link], timeout: APIClient.slow)
            url = ""
            model.show("Canvas connected. Your assignments are syncing.")
            await model.changed()
            onConnected()
        } catch { self.error = model.handle(error) }
    }
}

/// Sources › Canvas › Connect.
struct CanvasFeedSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form {
                CanvasConnectSections { dismiss() }
            }
            .navigationTitle("Connect Canvas")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
            }
        }
    }
}
