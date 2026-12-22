import Combine
import SwiftUI
import UIKit

/// One class chat (the web's /chats/[id]): messages and the message box for members, or what a
/// student who can't read it yet can do (ask to join, wait, ask again).
struct ChatRoomView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.scenePhase) private var scenePhase
    @State private var store: ChatStore
    @State private var replyId: String?
    @State private var reporting: ChatMessage?
    @State private var removing: ChatMessage?
    @State private var info = false
    private let courseId: String?

    init(roomId: String, courseId: String? = nil) {
        _store = State(initialValue: ChatStore(roomId: roomId))
        self.courseId = courseId
    }

    var body: some View {
        VStack(spacing: 0) {
            if let room = store.room {
                if room.access.canRead {
                    ChatStatusBar(notice: room.pinnedNotice, offline: store.offline) { info = true }
                    if store.loaded {
                        ChatTranscript(store: store, canPost: room.access.canPost, moderator: room.access.isModerator,
                                       unobscured: !info && reporting == nil && removing == nil && model.openTaskId == nil, actions: actions)
                            .safeAreaInset(edge: .bottom, spacing: 0) {
                                if room.access.canPost {
                                    ChatComposer(code: room.courseCode, replyTo: replyTarget) { text, reply in
                                        await store.send(text, replyTo: reply, model: model)
                                    } typing: {
                                        store.touched()
                                    }
                                } else {
                                    ChatClosedLine(text: room.access.silencedUntil.map { "A moderator paused your messages until \(ChatStore.untilLabel($0, clock: model.clock))." } ?? "This chat is read-only.")
                                }
                            }
                    } else if let error = store.error {
                        LoadState(error: error, loading: false) { await store.reload(model) }
                            .padding()
                    } else {
                        Spacer()
                        ProgressView().accessibilityLabel("Loading")
                        Spacer()
                    }
                } else {
                    ScrollView {
                        ChatGate(room: room, courseId: courseId) { r in await store.adopt(r, model: model) }
                            .padding(.horizontal, 24)
                            .padding(.vertical, 56)
                            .frame(maxWidth: .infinity)
                    }
                }
            } else if let error = store.error {
                ScrollView {
                    VStack(spacing: 12) {
                        Text(store.notFound ? "This chat isn’t available." : error).font(.drBody).foregroundStyle(DR.ink2).multilineTextAlignment(.center)
                        if !store.notFound {
                            Button("Try again") { Task { await store.reload(model) } }.buttonStyle(.drSecondary)
                        }
                    }
                    .padding(.horizontal, 24).padding(.vertical, 56).frame(maxWidth: .infinity)
                }
            } else {
                Spacer()
                ProgressView().accessibilityLabel("Loading")
                Spacer()
            }
        }
        .frame(maxWidth: 880)
        .frame(maxWidth: .infinity)
        .background(DR.bg)
        .navigationTitle(store.room?.courseCode ?? "")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if let room = store.room {
                ToolbarItem(placement: .principal) {
                    ChatTitle(room: room) { info = true }
                }
                ToolbarItem(placement: .primaryAction) {
                    Button("Chat details", systemImage: "info.circle") { info = true }
                }
            }
        }
        .onAppear { model.chatOpen = true }
        .onDisappear { model.chatOpen = false }
        .onChange(of: store.historyRevision) {
            replyId = nil
            reporting = nil
            removing = nil
            if store.room?.access.canRead != true { info = false }
        }
        .onChange(of: store.messages) { _, messages in
            if let reporting, !messages.contains(where: { $0.id == reporting.id && $0.state == "visible" }) { self.reporting = nil }
            if let removing, !messages.contains(where: { $0.id == removing.id }) { self.removing = nil }
        }
        // Polls only while this chat is on screen and the app is in the foreground.
        .task(id: scenePhase == .active) {
            guard scenePhase == .active else { return }
            store.clock = model.clock
            await store.run(model)
        }
        .sheet(isPresented: $info) {
            ChatInfoSheet(store: store).environment(model)
        }
        .sheet(item: $reporting) { m in
            ChatReportSheet(roomId: store.roomId, message: m) { blocked in
                if blocked { Task { await store.reload(model) } }
            }
            .environment(model)
        }
        .confirmationDialog(removing?.author?.isSelf == true ? "Delete message?" : "Remove message?", isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }), titleVisibility: .visible, presenting: removing) { m in
            Button(m.author?.isSelf == true ? "Delete" : "Remove", role: .destructive) { Task { await store.remove(m, model: model) } }
        } message: { m in
            Text(m.author?.isSelf == true ? "It’s deleted for everyone." : "It’s removed for everyone.")
        }
    }

    // A late refusal may restore the draft, but never a quote that was removed while sending.
    private var replyTarget: Binding<ChatMessage?> {
        Binding(get: {
            guard let replyId else { return nil }
            return store.messages.first { $0.id == replyId && $0.state == "visible" }
        }, set: { replyId = $0?.id })
    }

    private var actions: ChatActions {
        ChatActions(
            reply: { replyId = $0.id },
            copy: { m in
                UIPasteboard.general.string = m.body
                model.show("Copied")
            },
            report: { reporting = $0 },
            block: { m in
                guard let a = m.author else { return }
                Task { await store.block(memberId: a.memberId, name: a.name, model: model) }
            },
            remove: { removing = $0 },
            release: { m in Task { await store.release(m, model: model) } },
            retry: { item in Task { await store.retry(item, model: model) } },
            discard: { store.discard($0) },
            markRead: { await store.markRead(model) },
            loadOlder: { await store.loadOlder(model) }
        )
    }
}

/// What a row can ask the room to do.
struct ChatActions {
    var reply: (ChatMessage) -> Void
    var copy: (ChatMessage) -> Void
    var report: (ChatMessage) -> Void
    var block: (ChatMessage) -> Void
    var remove: (ChatMessage) -> Void
    var release: (ChatMessage) -> Void
    var retry: (LocalChatMessage) -> Void
    var discard: (LocalChatMessage) -> Void
    var markRead: () async -> Void
    var loadOlder: () async -> Void
}

/// Course code over term and school; opens the details.
private struct ChatTitle: View {
    let room: ChatRoom
    let open: () -> Void

    var body: some View {
        Button(action: open) {
            VStack(spacing: 0) {
                Text(room.courseCode).font(.drBody.weight(.semibold)).foregroundStyle(DR.ink).lineLimit(1)
                Text(sub).font(.drMeta).foregroundStyle(DR.ink3).lineLimit(1)
            }
            .frame(maxWidth: 260)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(room.courseCode), \(sub)")
        .accessibilityHint("Shows chat details")
    }

    private var sub: String {
        ([room.termLabel, room.school] + (room.readOnly ? ["Read-only"] : [])).joined(separator: " · ")
    }
}

/// The pinned notice, and a line while the server can't be reached.
private struct ChatStatusBar: View {
    let notice: String?
    let offline: Bool
    let open: () -> Void

    var body: some View {
        VStack(spacing: 0) {
            if offline {
                StatusLine(tone: .warn, text: "Offline")
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 16).padding(.vertical, 6)
            }
            if let notice {
                Button(action: open) {
                    HStack(alignment: .top, spacing: 8) {
                        Image(systemName: "pin").font(.caption).foregroundStyle(DR.ink3).padding(.top, 2)
                        Text(notice).font(.drSmall).foregroundStyle(DR.ink2).lineLimit(2).multilineTextAlignment(.leading)
                        Spacer(minLength: 0)
                    }
                    .padding(.horizontal, 16).padding(.vertical, 8)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Pinned: \(notice)")
                .overlay(alignment: .bottom) { Rectangle().fill(DR.line).frame(height: 1) }
            }
        }
    }
}

// MARK: - Messages

private struct ChatTranscript: View {
    let store: ChatStore
    let canPost: Bool
    let moderator: Bool
    let unobscured: Bool
    let actions: ChatActions
    @Environment(\.scenePhase) private var scenePhase
    @State private var atBottom = false
    @State private var seenSeq = 0
    @State private var unseen = 0
    /// At the latest message when the keyboard started to open: stay there once it's up.
    @State private var keepLatest = false
    private static let bottom = "chat-bottom"

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    if store.hasMore {
                        OlderMessagesRow(loading: store.loadingOlder) { await older(proxy) }
                    }
                    if store.lines.isEmpty && store.pending.isEmpty {
                        Text("No messages yet").font(.drBody).foregroundStyle(DR.ink3).frame(maxWidth: .infinity).padding(.vertical, 64)
                    }
                    ForEach(store.lines) { line in
                        ChatLineRow(line: line, canPost: canPost, moderator: moderator, actions: actions)
                    }
                    ForEach(store.pending) { item in
                        let quote = item.replyToId.flatMap { id in store.messages.first { $0.id == id && $0.state == "visible" } }
                        PendingRow(item: item, quote: quote, canRetry: canPost, retry: { actions.retry(item) }, discard: { actions.discard(item) })
                    }
                    Color.clear.frame(height: 1).id(Self.bottom)
                        .onGeometryChange(for: Bool.self) { geometry in
                            guard let viewport = geometry.bounds(of: .scrollView) else { return false }
                            return viewport.intersects(CGRect(origin: .zero, size: geometry.size))
                        } action: { atBottom = $0 }
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 12)
            }
            .startAtBottom()
            .scrollDismissesKeyboard(.interactively)
            .overlay(alignment: .bottom) {
                if !atBottom {
                    Button {
                        withAnimation(.easeOut(duration: 0.2)) { proxy.scrollTo(Self.bottom, anchor: .bottom) }
                    } label: {
                        Label(unseen > 0 ? "\(unseen) new" : "Latest", systemImage: "arrow.down")
                            .font(.drSmall.weight(.medium))
                            .foregroundStyle(DR.ink)
                            .padding(.horizontal, 12).frame(minHeight: 44)
                            .background(DR.surface, in: Capsule())
                            .overlay(Capsule().strokeBorder(DR.line))
                    }
                    .buttonStyle(.plain)
                    .padding(.bottom, 10)
                    .transition(.opacity)
                }
            }
            .onAppear {
                // Opens at the first unread message from someone else, or the latest.
                if let first = store.lines.first(where: \.isNew) {
                    DispatchQueue.main.async { proxy.scrollTo(first.id, anchor: .top) }
                } else {
                    DispatchQueue.main.async { proxy.scrollTo(Self.bottom, anchor: .bottom) }
                }
                seenSeq = store.lines.last?.message.seq ?? 0
            }
            .onChange(of: store.lines.last?.id) {
                guard let last = store.lines.last else { return }
                if atBottom || last.message.author?.isSelf == true {
                    withAnimation(.easeOut(duration: 0.2)) { proxy.scrollTo(Self.bottom, anchor: .bottom) }
                } else {
                    unseen = store.lines.reversed().prefix { $0.message.seq > seenSeq }.filter { $0.message.author?.isSelf != true }.count
                }
            }
            .onChange(of: store.pending.count) { old, new in
                // Your own message: follow it down even while reading history.
                if new > old { withAnimation(.easeOut(duration: 0.2)) { proxy.scrollTo(Self.bottom, anchor: .bottom) } }
            }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in
                keepLatest = atBottom
            }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidShowNotification)) { _ in
                if keepLatest { withAnimation(.easeOut(duration: 0.2)) { proxy.scrollTo(Self.bottom, anchor: .bottom) } }
                keepLatest = false
            }
            .task(id: readTarget) {
                // Let the initial scroll to the first unread message finish before acknowledging it.
                guard let target = readTarget else { return }
                do { try await Task.sleep(for: .milliseconds(300)) } catch { return }
                guard !Task.isCancelled, target == readTarget else { return }
                unseen = 0
                seenSeq = target
                await actions.markRead()
            }
        }
    }

    private var readTarget: Int? {
        guard atBottom, unobscured, scenePhase == .active else { return nil }
        return store.lines.last?.message.seq
    }

    private func older(_ proxy: ScrollViewProxy) async {
        let anchor = store.lines.first?.id
        await actions.loadOlder()
        if !Task.isCancelled, let anchor, anchor != store.lines.first?.id { proxy.scrollTo(anchor, anchor: .top) }
    }
}

private extension View {
    /// Opens at the latest message, with a short chat sitting just above the message box, without
    /// pinning the view to the bottom as messages arrive (that would move what someone is reading).
    @ViewBuilder func startAtBottom() -> some View {
        if #available(iOS 18, *) {
            defaultScrollAnchor(.bottom, for: .initialOffset)
                .defaultScrollAnchor(.bottom, for: .alignment)
        } else {
            defaultScrollAnchor(.bottom)
        }
    }
}

private struct OlderMessagesRow: View {
    let loading: Bool
    let load: () async -> Void

    var body: some View {
        HStack {
            if loading {
                ProgressView()
            } else {
                Button("Earlier messages") { Task { await load() } }
                    .font(.drSmall.weight(.medium))
                    .foregroundStyle(DR.accentText)
            }
        }
        .frame(maxWidth: .infinity, minHeight: 44)
        .task { await load() }
    }
}

private struct ChatLineRow: View {
    let line: ChatLine
    let canPost: Bool
    let moderator: Bool
    let actions: ChatActions

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let day = line.day {
                ChatDivider(text: day, tint: DR.line, ink: DR.ink3, weight: .medium)
                    .padding(.top, 16).padding(.bottom, 4)
            }
            if line.isNew {
                ChatDivider(text: "New", tint: DR.accent.opacity(0.4), ink: DR.accentText, weight: .semibold)
                    .padding(.top, 12)
            }
            ChatMessageRow(line: line, moderator: moderator, release: actions.release, remove: actions.remove)
                .contentShape(.contextMenuPreview, RoundedRectangle(cornerRadius: 10, style: .continuous))
                .contextMenu { menu }
                .accessibilityActions { menu }
        }
    }

    @ViewBuilder private var menu: some View {
        let m = line.message
        let own = m.author?.isSelf == true
        if canPost && m.state == "visible" {
            Button("Reply", systemImage: "arrowshape.turn.up.left") { actions.reply(m) }
        }
        Button("Copy text", systemImage: "doc.on.doc") { actions.copy(m) }
        if !own && m.state == "visible" {
            Button("Report…", systemImage: "flag") { actions.report(m) }
            if let a = m.author {
                Button("Block \(a.name)", systemImage: "hand.raised") { actions.block(m) }
            }
        }
        if own || moderator {
            Button(own ? "Delete" : "Remove", systemImage: "trash", role: .destructive) { actions.remove(m) }
        }
    }
}

private struct ChatDivider: View {
    let text: String
    let tint: Color
    let ink: Color
    let weight: Font.Weight

    var body: some View {
        HStack(spacing: 10) {
            Rectangle().fill(tint).frame(height: 1)
            Text(text).font(.drMeta.weight(weight)).foregroundStyle(ink).fixedSize()
            Rectangle().fill(tint).frame(height: 1)
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }
}

private struct ChatMessageRow: View {
    let line: ChatLine
    let moderator: Bool
    let release: (ChatMessage) -> Void
    let remove: (ChatMessage) -> Void

    var body: some View {
        let m = line.message
        VStack(alignment: .leading, spacing: 2) {
            if line.startsGroup {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(m.author?.name ?? "").font(.drSmall.weight(.semibold)).foregroundStyle(DR.ink).lineLimit(1)
                    if m.author?.role == "moderator" {
                        Text("Moderator").font(.drMeta.weight(.medium)).foregroundStyle(DR.accentText)
                    }
                    Text(line.time).font(.drMeta).foregroundStyle(DR.ink3).monospacedDigit()
                }
            }
            if let r = m.replyTo {
                ChatQuote(name: r.available ? r.name : nil, excerpt: r.available ? r.excerpt : nil)
            }
            Text(ChatText.attributed(m.body))
                .font(.drBody)
                .foregroundStyle(DR.ink)
                .fixedSize(horizontal: false, vertical: true)
            if m.state == "held" {
                HStack(spacing: 12) {
                    Text(m.held == "review" ? "Waiting for review" : "Held · \(m.held ?? "")").font(.drMeta.weight(.medium)).foregroundStyle(DR.warn)
                    if moderator && m.author?.isSelf != true {
                        Button("Release") { release(m) }.font(.drMeta.weight(.semibold)).foregroundStyle(DR.accentText)
                        Button("Remove") { remove(m) }.font(.drMeta.weight(.semibold)).foregroundStyle(DR.danger)
                    }
                }
                .buttonStyle(.borderless)
                .padding(.top, 2)
            }
        }
        .padding(.top, line.startsGroup ? 12 : 2)
        .padding(.bottom, 2)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(label)
    }

    private var label: String {
        let m = line.message
        var parts = [m.author?.name ?? "", line.time]
        if let r = m.replyTo { parts.append(r.available ? "replying to \(r.name ?? "")" : "replying to a message that’s no longer available") }
        parts.append(m.body)
        if m.state == "held" { parts.append(m.held == "review" ? "Waiting for review" : "Held, \(m.held ?? "")") }
        return parts.filter { !$0.isEmpty }.joined(separator: ", ")
    }
}

private struct ChatQuote: View {
    let name: String?
    let excerpt: String?

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            if let name {
                Text(name).font(.drSmall.weight(.medium)).foregroundStyle(DR.ink2).layoutPriority(1)
                Text(excerpt ?? "").font(.drSmall).foregroundStyle(DR.ink3)
            } else {
                Text("Message unavailable").font(.drSmall).foregroundStyle(DR.ink3)
            }
        }
        .lineLimit(1)
        .padding(.leading, 8)
        .overlay(alignment: .leading) { Rectangle().fill(DR.lineStrong).frame(width: 2) }
        .padding(.bottom, 2)
    }
}

private struct PendingRow: View {
    let item: LocalChatMessage
    let quote: ChatMessage?
    let canRetry: Bool
    let retry: () -> Void
    let discard: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            if item.replyToId != nil {
                ChatQuote(name: quote?.author?.name, excerpt: quote?.body)
            }
            Text(item.body).font(.drBody).foregroundStyle(item.status == .failed ? DR.ink2 : DR.ink3).fixedSize(horizontal: false, vertical: true)
            if item.status == .sending {
                Text("Sending…").font(.drMeta).foregroundStyle(DR.ink3)
            } else {
                HStack(spacing: 14) {
                    Text("Not sent").font(.drMeta).foregroundStyle(DR.danger)
                    if canRetry {
                        Button(action: retry) { Text("Retry").frame(minHeight: 44) }.font(.drMeta.weight(.semibold)).foregroundStyle(DR.danger)
                    }
                    Button(action: discard) { Text("Delete").frame(minHeight: 44) }.font(.drMeta).foregroundStyle(DR.ink3)
                }
                .buttonStyle(.borderless)
                .frame(minHeight: 32)
            }
        }
        .padding(.vertical, 2)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Plain text with web links (http and https only) made tappable. Nothing else is interpreted.
enum ChatText {
    private static let links = try? NSRegularExpression(pattern: #"\bhttps?://[^\s<>"'`]+"#, options: [.caseInsensitive])

    static func attributed(_ body: String) -> AttributedString {
        guard let links else { return AttributedString(body) }
        let ns = body as NSString
        var out = AttributedString()
        var last = 0
        for match in links.matches(in: body, range: NSRange(location: 0, length: ns.length)) {
            var raw = ns.substring(with: match.range)
            while let c = raw.last, "),.;:!?]".contains(c) { raw.removeLast() }
            let start = match.range.location
            if start > last { out += AttributedString(ns.substring(with: NSRange(location: last, length: start - last))) }
            var piece = AttributedString(raw)
            if let url = URL(string: raw), let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http", url.host != nil {
                piece.link = url
                piece.foregroundColor = DR.accentText
                piece.underlineStyle = .single
            }
            out += piece
            last = start + (raw as NSString).length
        }
        if last < ns.length { out += AttributedString(ns.substring(from: last)) }
        return out
    }
}

// MARK: - Message box

private struct ChatComposer: View {
    let code: String
    @Binding var replyTo: ChatMessage?
    /// Returns the server's reason when it refuses the message.
    let send: (String, ChatMessage?) async -> String?
    let typing: () -> Void
    @State private var text = ""
    @State private var error: String?
    /// Text put back after a refusal; its change isn't the student typing, so it keeps the error shown.
    @State private var restored: String?
    @FocusState private var focused: Bool
    private let max = 2000

    private var remaining: Int { max - text.precomposedStringWithCanonicalMapping.utf16.count }
    private var canSend: Bool { !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && remaining >= 0 }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let r = replyTo {
                HStack(spacing: 8) {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text("Replying to").font(.drMeta).foregroundStyle(DR.ink3)
                        Text(r.author?.name ?? "").font(.drMeta.weight(.medium)).foregroundStyle(DR.ink2).layoutPriority(1)
                        Text(r.body).font(.drMeta).foregroundStyle(DR.ink3)
                    }
                    .lineLimit(1)
                    Spacer(minLength: 0)
                    Button { replyTo = nil } label: {
                        Image(systemName: "xmark").font(.caption.weight(.semibold)).foregroundStyle(DR.ink3)
                            .frame(width: 44, height: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Cancel reply")
                }
            }
            HStack(alignment: .bottom, spacing: 6) {
                TextField("Message", text: $text, axis: .vertical)
                    .font(.drBody)
                    .lineLimit(1...6)
                    .focused($focused)
                    .padding(.vertical, 10)
                    .accessibilityLabel("Message \(code)")
                    .onChange(of: text) { _, new in
                        if new == restored { restored = nil; return }
                        if error != nil { error = nil }
                        typing()
                    }
                Button(action: submit) {
                    Image(systemName: "arrow.up")
                        .font(.body.weight(.semibold))
                        .frame(width: 34, height: 34)
                        .background(canSend ? DR.actionWash : DR.surface2, in: Circle())
                        .foregroundStyle(canSend ? DR.actionInk : DR.ink3)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(!canSend)
                .accessibilityLabel("Send")
            }
            .padding(.leading, 12)
            .padding(.trailing, 2)
            .background(DR.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(focused ? DR.accent : DR.lineStrong.opacity(0.55), lineWidth: 1))
            if error != nil || remaining < 200 {
                HStack {
                    if let error { Text(error).font(.drMeta).foregroundStyle(DR.danger) }
                    Spacer()
                    if remaining < 200 {
                        Text("\(remaining)").font(.drMeta).monospacedDigit().foregroundStyle(remaining < 0 ? DR.danger : DR.ink3)
                    }
                }
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, 8)
        .padding(.bottom, 8)
        .background(DR.bg)
        .overlay(alignment: .top) { Rectangle().fill(DR.line).frame(height: 1) }
    }

    private func submit() {
        let body = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !body.isEmpty, remaining >= 0 else { return }
        let reply = replyTo
        text = ""
        replyTo = nil
        error = nil
        Task {
            if let refused = await send(body, reply) {
                // Refused by the rules or a limit: give the text back so it can be edited.
                if text.isEmpty, replyTo == nil {
                    restored = body
                    text = body
                    replyTo = reply
                }
                error = refused
                UIAccessibility.post(notification: .announcement, argument: refused)
            }
        }
    }
}

private struct ChatClosedLine: View {
    let text: String

    var body: some View {
        Text(text)
            .font(.drSmall).foregroundStyle(DR.ink3).multilineTextAlignment(.center)
            .frame(maxWidth: .infinity)
            .padding(.horizontal, 16).padding(.vertical, 14)
            .background(DR.bg)
            .overlay(alignment: .top) { Rectangle().fill(DR.line).frame(height: 1) }
    }
}

// MARK: - Before joining

/// Everything a student sees in a chat they can't read yet (the web's RoomGate).
struct ChatGate: View {
    @Environment(AppModel.self) private var model
    let room: ChatRoom
    let courseId: String?
    let changed: (ChatRoom) async -> Void
    @State private var asking = false
    @State private var contact = false
    @State private var busy = false
    @State private var settings = false

    private var a: ChatAccess { room.access }

    var body: some View {
        VStack(spacing: 14) {
            switch a.state {
            case "pending":
                StatusLine(tone: .info, text: "Waiting for approval")
                if let req = a.request {
                    (Text("Reference ").foregroundStyle(DR.ink2) + Text(req.reference).fontWeight(.semibold).foregroundStyle(DR.ink))
                        .font(.drBody)
                        .textSelection(.enabled)
                }
                note(room.verificationNote)
                Button("Cancel request") { Task { await act("request", method: "DELETE", done: "Request cancelled") } }
                    .buttonStyle(.drQuiet).disabled(busy)
            case "rejected":
                StatusLine(tone: .error, text: "Request declined")
                if let reason = a.request?.reason { Text(reason).font(.drBody).foregroundStyle(DR.ink).multilineTextAlignment(.center) }
                note(a.request?.note)
                later
                buttons
            case "removed":
                StatusLine(tone: .error, text: "Removed from this chat")
                later
                buttons
            case "left":
                StatusLine(tone: .off, text: "You left this chat")
                if a.canRejoin {
                    Button("Rejoin") { Task { await act("rejoin", method: "POST", done: "Rejoined") } }
                        .buttonStyle(.drPrimary).disabled(busy)
                }
                ask
            case "reverify", "email_changed":
                StatusLine(tone: .warn, text: a.state == "email_changed" ? "Your email changed" : "Confirm your enrollment")
                if room.phase != "open" { Text("This chat is closed.").font(.drBody).foregroundStyle(DR.ink2) }
                ask
            case "verify_email":
                StatusLine(tone: .warn, text: "Verify your school email to join")
                Button("Verify email") { settings = true }.buttonStyle(.drPrimary)
            case "ineligible":
                StatusLine(tone: .off, text: "Only for students at \(room.school)")
                contactButton
            case "banned_room":
                StatusLine(tone: .error, text: "You can’t join this chat")
                Link("Appeal", destination: model.chatSupportURL).buttonStyle(.drQuiet)
            case "banned":
                StatusLine(tone: .error, text: "Your account can’t use class chats")
                Link("Appeal", destination: model.chatSupportURL).buttonStyle(.drQuiet)
            case "archived":
                StatusLine(tone: .off, text: "This chat was archived")
            default:
                if room.phase != "open" { StatusLine(tone: .off, text: "This chat is closed") }
                ask
            }
        }
        .multilineTextAlignment(.center)
        .frame(maxWidth: 480)
        .navigationDestination(isPresented: $settings) { SettingsView() }
        .sheet(isPresented: $asking) {
            ChatRequestSheet(room: room, courseId: courseId) { r in await changed(r) }.environment(model)
        }
        .sheet(isPresented: $contact) {
            ChatContactSheet(roomId: room.id).environment(model)
        }
    }

    @ViewBuilder private var ask: some View {
        if a.canRequest {
            Button(a.state == "none" ? "Request to join" : (a.state == "reverify" || a.state == "email_changed") ? "Confirm enrollment" : "Request again") { asking = true }
                .buttonStyle(.drPrimary)
        }
    }

    @ViewBuilder private var contactButton: some View {
        if a.canContact && !a.canRequest {
            Button("Contact moderators") { contact = true }.buttonStyle(.drQuiet)
        }
    }

    @ViewBuilder private var buttons: some View {
        ask
        contactButton
    }

    @ViewBuilder private var later: some View {
        if !a.canRequest, let at = ISO.date(a.reapplyAt), at > Date() {
            Text("You can ask again after \(ChatStore.untilLabel(a.reapplyAt, clock: model.clock)).").font(.drSmall).foregroundStyle(DR.ink3)
        }
    }

    @ViewBuilder private func note(_ text: String?) -> some View {
        if let text, !text.isEmpty { Text(text).font(.drBody).foregroundStyle(DR.ink2) }
    }

    private func act(_ path: String, method: String, done: String) async {
        busy = true
        defer { busy = false }
        do {
            let r: ChatRoom = method == "DELETE"
                ? try await model.api.delete("/api/chats/\(room.id)/\(path)")
                : try await model.api.post("/api/chats/\(room.id)/\(path)")
            await changed(r)
            model.show(done)
        } catch { model.show(model.handle(error)) }
    }
}
