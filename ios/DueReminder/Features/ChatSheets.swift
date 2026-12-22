import SwiftUI

/// Chat details (the web's RoomInfo): search, pinned notice, mute, members, rules, contact, leave.
struct ChatInfoSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let store: ChatStore
    @State private var query = ""
    @State private var results: [ChatMessage]?
    @State private var members: [ChatMember]?
    @State private var pinned = ""
    @State private var contact = false
    @State private var leaving = false
    @State private var busy = false

    var body: some View {
        NavigationStack {
            if let room = store.room {
                Form {
                    Section {
                        Text(([room.courseTitle].compactMap { $0 } + [room.termLabel, room.school]).joined(separator: " · "))
                            .font(.drSmall).foregroundStyle(DR.ink2)
                    }
                    if room.access.canRead {
                        Section {
                            TextField("Search messages", text: $query)
                                .textInputAutocapitalization(.never)
                                .submitLabel(.search)
                            if let results {
                                let visible = store.visibleSearchResults(results)
                                if visible.isEmpty {
                                    Text("No results").font(.drSmall).foregroundStyle(DR.ink3)
                                }
                                ForEach(visible) { m in SearchResultRow(message: m, clock: model.clock) }
                            }
                        }
                    }
                    if room.access.isModerator {
                        Section {
                            TextField("Pinned notice", text: $pinned, axis: .vertical)
                                .lineLimit(2...5)
                            Button(pinned.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "Unpin" : "Save") { Task { await savePinned() } }
                                .disabled(busy || pinned.trimmingCharacters(in: .whitespacesAndNewlines) == (room.pinnedNotice ?? ""))
                        }
                    }
                    if let me = room.me {
                        Section("Notifications") {
                            Toggle("Mute", isOn: Binding(get: { me.notificationsMuted }, set: { on in Task { await setMuted(on) } }))
                                .disabled(busy)
                        }
                    }
                    if room.access.canRead {
                        Section {
                            if let members {
                                ForEach(members) { m in MemberRow(member: m, clock: model.clock) { Task { await block(m) } } }
                            } else {
                                ProgressView().frame(maxWidth: .infinity)
                            }
                        } header: {
                            HStack {
                                Text("Members")
                                Spacer()
                                if let members { Text("\(members.count)").monospacedDigit() }
                            }
                        }
                    }
                    Section("Rules") {
                        ForEach(Array(room.rules.enumerated()), id: \.element) { i, rule in
                            HStack(alignment: .firstTextBaseline, spacing: 8) {
                                Text("\(i + 1).").font(.drSmall).foregroundStyle(DR.ink3).monospacedDigit()
                                Text(rule).font(.drSmall).foregroundStyle(DR.ink)
                            }
                        }
                    }
                    if room.access.canContact || room.me != nil {
                        Section {
                            if room.access.canContact {
                                Button("Contact moderators") { contact = true }
                            }
                            if room.me != nil {
                                Button("Leave chat", role: .destructive) { leaving = true }
                                    .confirmationDialog("Leave \(room.courseCode)?", isPresented: $leaving, titleVisibility: .visible) {
                                        Button("Leave", role: .destructive) { Task { await leave() } }
                                        Button("Stay", role: .cancel) {}
                                    } message: {
                                        let rejoinNotice = room.phase == "open" ? "You may need approval to rejoin." : "You can’t rejoin while this chat is closed."
                                        Text(room.access.isModerator ? "You’ll lose your moderator role. \(rejoinNotice)" : rejoinNotice)
                                    }
                            }
                        }
                    }
                }
                .navigationTitle(room.courseCode)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
                }
                .sheet(isPresented: $contact) { ChatContactSheet(roomId: room.id).environment(model) }
                .task(id: store.historyRevision) {
                    members = nil
                    results = nil
                    query = ""
                    pinned = room.pinnedNotice ?? ""
                    if room.access.canRead { await loadMembers() }
                }
                .task(id: query) {
                    results = nil
                    let q = query.trimmingCharacters(in: .whitespaces)
                    guard room.access.canRead, q.count >= 2 else { return }
                    try? await Task.sleep(for: .milliseconds(300))
                    guard !Task.isCancelled else { return }
                    await search(q)
                }
            }
        }
    }

    private var base: String { "/api/chats/\(store.roomId)" }

    private func loadMembers() async {
        let revision = store.historyRevision
        do {
            let r: ChatMemberList = try await model.api.get("\(base)/members", cache: false)
            guard !Task.isCancelled, revision == store.historyRevision else { return }
            members = r.members
        } catch is CancellationError {
        } catch {
            guard !Task.isCancelled, revision == store.historyRevision, !store.lostAccess(error) else { return }
            model.show(model.handle(error))
        }
    }

    private func search(_ q: String) async {
        let revision = store.historyRevision
        let encoded = q.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed.subtracting(CharacterSet(charactersIn: "&+=?#"))) ?? ""
        do {
            let r: ChatSearch = try await model.api.get("\(base)/search?q=\(encoded)", cache: false)
            guard !Task.isCancelled, revision == store.historyRevision, q == query.trimmingCharacters(in: .whitespaces) else { return }
            results = r.messages
        } catch is CancellationError {
        } catch {
            guard !Task.isCancelled, revision == store.historyRevision, !store.lostAccess(error) else { return }
            model.show(model.handle(error))
        }
    }

    private func setMuted(_ on: Bool) async {
        let revision = store.historyRevision
        busy = true
        defer { busy = false }
        do {
            let r: ChatRoom = try await model.api.patch("\(base)/settings", ["muted": on])
            guard revision == store.historyRevision else { return }
            await store.adopt(r, model: model)
        } catch {
            guard revision == store.historyRevision, !store.lostAccess(error) else { return }
            model.show(model.handle(error))
        }
    }

    private func savePinned() async {
        busy = true
        defer { busy = false }
        let text = pinned.trimmingCharacters(in: .whitespacesAndNewlines)
        do {
            let _: OK = try await model.api.patch("/api/admin/chats/rooms/\(store.roomId)/notes", ["pinnedNotice": text.isEmpty ? nil : text])
            model.show(text.isEmpty ? "Unpinned" : "Pinned")
            await store.refreshRoom(model)
        } catch { model.show(model.handle(error)) }
    }

    private func block(_ m: ChatMember) async {
        do {
            if m.blocked {
                let _: OK = try await model.api.delete("\(base)/members/\(m.id)/block")
                model.show("Unblocked \(m.name)")
            } else {
                let _: OK = try await model.api.post("\(base)/members/\(m.id)/block")
                model.show("Blocked \(m.name)")
            }
            results = nil
            members = nil
            query = ""
            await store.reload(model)
        } catch { model.show(model.handle(error)) }
    }

    private func leave() async {
        guard let code = store.room?.courseCode else { return }
        busy = true
        defer { busy = false }
        do {
            let r: ChatRoom = try await model.api.post("\(base)/leave")
            await store.adopt(r, model: model)
            model.show("Left \(code)")
            dismiss()
        } catch { model.show(model.handle(error)) }
    }
}

private struct SearchResultRow: View {
    let message: ChatMessage
    let clock: Clock

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 6) {
                Text(message.author?.name ?? "").font(.drMeta.weight(.semibold)).foregroundStyle(DR.ink2).lineLimit(1)
                Text(when).font(.drMeta).foregroundStyle(DR.ink3)
            }
            Text(message.body).font(.drSmall).foregroundStyle(DR.ink).lineLimit(3)
        }
        .accessibilityElement(children: .combine)
    }

    private var when: String {
        guard let d = ISO.date(message.createdAt) else { return "" }
        return "\(ChatStore.dayLabel(d, clock: clock)), \(clock.format(d, "h:mm a"))"
    }
}

private struct MemberRow: View {
    let member: ChatMember
    let clock: Clock
    let toggleBlock: () -> Void

    var body: some View {
        HStack(spacing: 8) {
            VStack(alignment: .leading, spacing: 1) {
                Text(member.name).font(.drBody).foregroundStyle(DR.ink).lineLimit(1)
                if !tags.isEmpty {
                    Text(tags.joined(separator: " · ")).font(.drMeta).foregroundStyle(DR.ink3).lineLimit(1)
                }
            }
            Spacer(minLength: 0)
            if !member.isSelf {
                Menu {
                    Button(member.blocked ? "Unblock \(member.name)" : "Block \(member.name)", action: toggleBlock)
                } label: {
                    Image(systemName: "ellipsis").foregroundStyle(DR.ink3).frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .accessibilityLabel("Actions for \(member.name)")
            }
        }
        .accessibilityElement(children: .contain)
    }

    private var tags: [String] {
        var out: [String] = []
        if member.role == "moderator" { out.append("Moderator") }
        if member.isSelf { out.append("You") }
        if member.blocked { out.append("Blocked") }
        if let until = member.silencedUntil, let d = ISO.date(until), d > Date() {
            out.append("Paused until \(ChatStore.untilLabel(until, clock: clock))")
        }
        return out
    }
}

/// Ask to join: a display name, an optional section, and the rules (the web's RequestDialog).
struct ChatRequestSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let room: ChatRoom
    let courseId: String?
    let done: (ChatRoom) async -> Void
    @State private var name = ""
    @State private var section = ""
    @State private var agreed = false
    @State private var busy = false
    @State private var error: String?

    private var valid: Bool { name.trimmingCharacters(in: .whitespaces).count >= 2 && agreed }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Text("\(room.termLabel) · \(room.school)").font(.drSmall).foregroundStyle(DR.ink2)
                }
                Section {
                    TextField("Display name", text: $name)
                        .textContentType(.nickname)
                        .onChange(of: name) { if name.count > 32 { name = String(name.prefix(32)) } }
                } footer: {
                    Text("Classmates see this name. Moderators also see your school email.")
                }
                if room.section == nil {
                    Section {
                        TextField("Section (optional)", text: $section)
                            .onChange(of: section) { if section.count > 24 { section = String(section.prefix(24)) } }
                    }
                }
                Section("Rules") {
                    ForEach(Array(room.rules.enumerated()), id: \.element) { i, rule in
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            Text("\(i + 1).").font(.drSmall).foregroundStyle(DR.ink3).monospacedDigit()
                            Text(rule).font(.drSmall).foregroundStyle(DR.ink)
                        }
                    }
                    Toggle("I agree to the rules", isOn: $agreed)
                }
                if let error {
                    Section { Text(error).font(.drSmall).foregroundStyle(DR.danger) }
                }
                Section {
                    Button { Task { await submit() } } label: {
                        if busy { ProgressView() } else { Text("Request to join") }
                    }
                    .buttonStyle(.dr(.primary, full: true))
                    .disabled(!valid || busy)
                    .listRowInsets(EdgeInsets())
                    .listRowBackground(Color.clear)
                }
            }
            .navigationTitle("Join \(room.courseCode)")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(busy) }
            }
            .onAppear {
                if name.isEmpty { name = room.access.request?.displayName ?? model.me?.name ?? "" }
                if section.isEmpty { section = room.section ?? room.access.request?.section ?? "" }
            }
        }
        .interactiveDismissDisabled(busy)
    }

    private func submit() async {
        guard valid, !busy else { return }
        busy = true
        error = nil
        defer { busy = false }
        let trimmedSection = section.trimmingCharacters(in: .whitespaces)
        do {
            let r: ChatRoom = try await model.api.post("/api/chats/\(room.id)/request", [
                "displayName": name.trimmingCharacters(in: .whitespaces),
                "section": room.section ?? (trimmedSection.isEmpty ? nil : trimmedSection),
                "acceptRules": true,
                "rulesVersion": room.rulesVersion,
                "courseId": courseId,
            ])
            await done(r)
            dismiss()
        } catch { self.error = model.handle(error) }
    }
}

/// Report a message to the chat's moderators (the web's ReportDialog).
struct ChatReportSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let roomId: String
    let message: ChatMessage
    let done: (Bool) -> Void
    @State private var reasons: [ChatRules.Reason] = []
    @State private var reason = ""
    @State private var note = ""
    @State private var block = false
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(message.author?.name ?? "").font(.drMeta.weight(.semibold)).foregroundStyle(DR.ink2)
                        Text(message.body).font(.drSmall).foregroundStyle(DR.ink).lineLimit(4)
                    }
                }
                Section("Reason") {
                    if reasons.isEmpty {
                        ProgressView().frame(maxWidth: .infinity)
                    } else {
                        Picker("Reason", selection: $reason) {
                            Text("Choose a reason").tag("")
                            ForEach(reasons) { r in Text(r.label).tag(r.id) }
                        }
                        .pickerStyle(.inline)
                        .labelsHidden()
                    }
                }
                Section {
                    TextField("Details (optional)", text: $note, axis: .vertical)
                        .lineLimit(2...5)
                        .onChange(of: note) { if note.count > 500 { note = String(note.prefix(500)) } }
                }
                if let name = message.author?.name {
                    Section { Toggle("Also block \(name)", isOn: $block) }
                }
                if let error {
                    Section { Text(error).font(.drSmall).foregroundStyle(DR.danger) }
                }
            }
            .navigationTitle("Report message")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(busy) }
                ToolbarItem(placement: .confirmationAction) {
                    if busy { ProgressView() } else { Button("Report") { Task { await submit() } }.disabled(reason.isEmpty) }
                }
            }
            .task {
                do {
                    let r: ChatRules = try await model.api.get("/api/chats/rules", cache: false)
                    reasons = r.reportReasons
                } catch is CancellationError {
                } catch { self.error = model.handle(error) }
            }
        }
        .interactiveDismissDisabled(busy)
    }

    private func submit() async {
        busy = true
        error = nil
        defer { busy = false }
        let trimmed = note.trimmingCharacters(in: .whitespacesAndNewlines)
        do {
            struct Reported: Decodable { let blocked: Bool }
            let r: Reported = try await model.api.post("/api/chats/\(roomId)/messages/\(message.id)/report", ["reason": reason, "note": trimmed.isEmpty ? nil : trimmed, "block": block])
            model.show(r.blocked ? "Reported and blocked \(message.author?.name ?? "")".trimmingCharacters(in: .whitespaces) : "Reported")
            done(r.blocked)
            dismiss()
        } catch { self.error = model.handle(error) }
    }
}

/// A short note to the chat's moderators (the web's ContactDialog).
struct ChatContactSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let roomId: String
    @State private var note = ""
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Message", text: $note, axis: .vertical)
                        .lineLimit(4...8)
                        .onChange(of: note) { if note.count > 500 { note = String(note.prefix(500)) } }
                } footer: {
                    Text("Don’t include passwords, ID numbers or grades.")
                }
                if let error {
                    Section { Text(error).font(.drSmall).foregroundStyle(DR.danger) }
                }
            }
            .navigationTitle("Contact moderators")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(busy) }
                ToolbarItem(placement: .confirmationAction) {
                    if busy { ProgressView() } else {
                        Button("Send") { Task { await send() } }
                            .disabled(note.trimmingCharacters(in: .whitespacesAndNewlines).count < 5)
                    }
                }
            }
        }
        .interactiveDismissDisabled(busy)
    }

    private func send() async {
        busy = true
        error = nil
        defer { busy = false }
        do {
            let _: OK = try await model.api.post("/api/chats/\(roomId)/contact", ["note": note.trimmingCharacters(in: .whitespacesAndNewlines)])
            model.show("Sent to moderators")
            dismiss()
        } catch { self.error = model.handle(error) }
    }
}
