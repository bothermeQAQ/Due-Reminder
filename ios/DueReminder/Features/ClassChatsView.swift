import SwiftUI

/// Class chats the student belongs to or asked to join (the web's /chats).
struct ClassChatsView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.scenePhase) private var scenePhase
    @State private var home: ChatHome?
    @State private var error: String?
    @State private var finding = false
    @State private var showBlocked = false
    @State private var settings = false

    var body: some View {
        PageList {
            if let home {
                content(home)
            } else {
                LoadState(error: error, loading: true) { await load() }
            }
        }
        .navigationTitle("Class chats")
        .toolbar {
            if let home, home.ineligible == nil {
                if !home.rooms.isEmpty {
                    ToolbarItem(placement: .primaryAction) {
                        Button("Find a chat", systemImage: "magnifyingglass") { finding = true }
                    }
                }
                ToolbarItem(placement: .secondaryAction) {
                    Button("Blocked", systemImage: "hand.raised") { showBlocked = true }
                }
            }
        }
        .navigationDestination(isPresented: $showBlocked) { BlockedChatsView() }
        .navigationDestination(isPresented: $settings) { SettingsView() }
        .sheet(isPresented: $finding, onDismiss: { Task { await load() } }) { FindChatSheet().environment(model) }
        .refreshable { await load() }
        // Checks for new messages every 30 s while the list is on screen and the app is open.
        .task(id: scenePhase == .active) {
            guard scenePhase == .active else { return }
            while !Task.isCancelled {
                await load()
                try? await Task.sleep(for: .seconds(30))
            }
        }
    }

    @ViewBuilder
    private func content(_ home: ChatHome) -> some View {
        let showSchool = Set(home.schools + home.rooms.map(\.school)).count > 1
        let past = home.rooms.filter { $0.state == "member" && $0.phase != "open" }
        let current = home.rooms.filter { !($0.state == "member" && $0.phase != "open") }
        if home.schools.count == 1, !showSchool, !home.rooms.isEmpty {
            Text(home.schools[0]).font(.drSmall).foregroundStyle(DR.ink2).listRowSeparator(.hidden)
        }
        empty(home)
        ForEach(current) { item in
            NavigationLink { ChatRoomView(roomId: item.id) } label: { ChatRowView(item: item, showSchool: showSchool) }
                .listRowSeparatorTint(DR.line)
        }
        if !past.isEmpty {
            Section {
                ForEach(past) { item in
                    NavigationLink { ChatRoomView(roomId: item.id) } label: { ChatRowView(item: item, showSchool: showSchool) }
                        .listRowSeparatorTint(DR.line)
                }
            } header: {
                MarginHeading(text: "Past terms")
            }
        }
    }

    @ViewBuilder
    private func empty(_ home: ChatHome) -> some View {
        let domain = model.me?.email.split(separator: "@").last.map(String.init) ?? ""
        switch home.ineligible {
        case "demo":
            EmptyChats(text: "Class chats aren’t available in the sample workspace.")
        case "verify_email":
            EmptyChats(text: "Verify your school email to join class chats.") {
                Button("Verify email") { settings = true }.buttonStyle(.drPrimary)
            }
        case "banned":
            EmptyChats(text: "Your account can’t use class chats.") {
                Link("Appeal", destination: model.chatSupportURL).buttonStyle(.drSecondary)
            }
        case "no_school" where home.rooms.isEmpty:
            EmptyChats(text: "No class chats for \(domain) yet.") {
                Link("Request a chat", destination: model.chatSupportURL).buttonStyle(.drPrimary)
                Button("Change email") { settings = true }.buttonStyle(.drSecondary)
            }
        default:
            if home.rooms.isEmpty {
                EmptyChats(text: "No class chats yet") {
                    Button("Find a chat") { finding = true }.buttonStyle(.drPrimary)
                }
            }
        }
    }

    private func load() async {
        do {
            home = try await model.api.get("/api/chats", cache: false)
            error = nil
        } catch is CancellationError {
        } catch {
            if home == nil { self.error = model.handle(error) }
        }
    }
}

extension AppModel {
    /// Where to ask for a chat or appeal a decision, on the support page.
    var chatSupportURL: URL { URL(string: "support#class-chats", relativeTo: serverURL)?.absoluteURL ?? serverURL }
}

/// A chat to open, and the course it was opened from (so a request can link that course).
/// Opened with `navigationDestination(item:)`: the More tab's path holds strings only.
struct ChatRoute: Hashable {
    let id: String
    var courseId: String?
}

/// Centered line and optional action, like the web's Empty.
struct EmptyChats<Action: View>: View {
    let text: String
    @ViewBuilder var action: Action

    var body: some View {
        VStack(spacing: 14) {
            Text(text).font(.drBody).foregroundStyle(DR.ink2).multilineTextAlignment(.center)
            action
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 40)
        .listRowSeparator(.hidden)
    }
}

extension EmptyChats where Action == EmptyView {
    init(text: String) { self.init(text: text) { EmptyView() } }
}

struct ChatRowView: View {
    let item: ChatListItem
    var showSchool = false

    var body: some View {
        HStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(item.courseCode)
                        .font(.drBody.weight(item.unread > 0 && !item.muted ? .semibold : .medium))
                        .foregroundStyle(DR.ink)
                        .layoutPriority(1)
                    if let title = item.courseTitle {
                        Text(title).font(.drSmall).foregroundStyle(DR.ink3).lineLimit(1)
                    }
                }
                Text(showSchool ? "\(item.termLabel) · \(item.school)" : item.termLabel)
                    .font(.drMeta).foregroundStyle(DR.ink3).lineLimit(1)
            }
            Spacer(minLength: 4)
            if let status = item.status {
                Text(status).font(.drMeta).foregroundStyle(statusColor)
            }
            if item.muted {
                Image(systemName: "bell.slash").font(.caption).foregroundStyle(DR.ink3).accessibilityLabel("Muted")
            }
            if item.unread > 0 {
                Text(item.unread > 99 ? "99+" : "\(item.unread)")
                    .font(.drMeta.weight(.semibold)).monospacedDigit()
                    .padding(.horizontal, 7).padding(.vertical, 2)
                    .frame(minWidth: 24)
                    .background(item.muted ? DR.surface2 : DR.accentSoft, in: Capsule())
                    .foregroundStyle(item.muted ? DR.ink3 : DR.accentText)
                    .accessibilityLabel("\(item.unread) unread")
            }
        }
        .padding(.vertical, 3)
        .accessibilityElement(children: .combine)
    }

    private var statusColor: Color {
        switch item.state {
        case "rejected", "removed": DR.danger
        case "pending": DR.ink2
        default: DR.warn
        }
    }
}

/// Chats at the student's school, by course code or title.
struct FindChatSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""
    @State private var result: ChatDirectory?
    @State private var error: String?
    @State private var route: ChatRoute?

    var body: some View {
        NavigationStack {
            List {
                if let result {
                    if result.rooms.isEmpty {
                        EmptyChats(text: "No results") {
                            Link("Request a chat", destination: model.chatSupportURL).buttonStyle(.drSecondary)
                        }
                    }
                    ForEach(result.rooms) { item in
                        Button { route = ChatRoute(id: item.id) } label: {
                            HStack {
                                ChatRowView(item: item)
                                Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(DR.ink3)
                            }
                            .frame(maxWidth: .infinity, minHeight: 44)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .listRowSeparatorTint(DR.line)
                    }
                } else {
                    LoadState(error: error, loading: error == nil) { await search() }
                }
            }
            .pageList()
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Course code or title")
            .navigationTitle("Find a class chat")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } }
            }
            .navigationDestination(item: $route) { r in ChatRoomView(roomId: r.id) }
            .task(id: query) {
                if !query.isEmpty { try? await Task.sleep(for: .milliseconds(250)) }
                guard !Task.isCancelled else { return }
                await search()
            }
        }
    }

    private func search() async {
        let q = query.trimmingCharacters(in: .whitespaces)
        let encoded = q.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed.subtracting(CharacterSet(charactersIn: "&+=?#"))) ?? ""
        do {
            let r: ChatDirectory = try await model.api.get("/api/chats/directory?q=\(encoded)", cache: false)
            guard !Task.isCancelled, q == query.trimmingCharacters(in: .whitespaces) else { return }
            result = r
            error = nil
        } catch is CancellationError {
        } catch {
            guard !Task.isCancelled, q == query.trimmingCharacters(in: .whitespaces) else { return }
            result = nil
            self.error = model.handle(error)
        }
    }
}

/// People the student blocked, in any chat.
struct BlockedChatsView: View {
    @Environment(AppModel.self) private var model
    @State private var list: [ChatBlock]?
    @State private var error: String?

    var body: some View {
        PageList {
            if let list {
                if list.isEmpty {
                    Text("No one").font(.drBody).foregroundStyle(DR.ink3).frame(maxWidth: .infinity).padding(.vertical, 24).listRowSeparator(.hidden)
                }
                ForEach(list) { b in
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(b.name).font(.drBody).foregroundStyle(DR.ink).lineLimit(1)
                            if let room = b.room { Text(room).font(.drMeta).foregroundStyle(DR.ink3).lineLimit(1) }
                        }
                        Spacer()
                        Button("Unblock") { Task { await unblock(b) } }
                            .buttonStyle(.borderless)
                            .font(.drSmall.weight(.semibold))
                            .foregroundStyle(DR.accentText)
                    }
                    .listRowSeparatorTint(DR.line)
                }
            } else {
                LoadState(error: error, loading: true) { await load() }
            }
        }
        .navigationTitle("Blocked")
        .refreshable { await load() }
        .task { await load() }
    }

    private func load() async {
        do {
            let r: ChatBlockList = try await model.api.get("/api/chats/blocks", cache: false)
            list = r.blocks
            error = nil
        } catch is CancellationError {
        } catch { self.error = model.handle(error) }
    }

    private func unblock(_ b: ChatBlock) async {
        do {
            let _: OK = try await model.api.delete("/api/chats/blocks/\(b.id)")
            model.show("Unblocked \(b.name)")
            await load()
        } catch { model.show(model.handle(error)) }
    }
}
