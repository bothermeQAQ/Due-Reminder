import Foundation
import Observation

/// One open class chat: state, messages, and a foreground poll for changes. The poll runs every 3 s
/// while the student is active, every 10 s when idle, backs off after errors, and stops when the
/// view goes away or the app leaves the foreground (the view's task is cancelled). Sends carry a key,
/// so a retry never posts twice. Nothing here is written to disk.
@MainActor
@Observable
final class ChatStore {
    let roomId: String
    private(set) var room: ChatRoom?
    private(set) var messages: [ChatMessage] = [] { didSet { relayout() } }
    /// The messages as the list shows them: day lines, the "New" line and author groups worked out once per change.
    private(set) var lines: [ChatLine] = []
    private(set) var pending: [LocalChatMessage] = []
    private(set) var hasMore = false
    private(set) var loaded = false
    private(set) var loadingOlder = false
    var error: String?
    var notFound = false
    var offline = false
    /// Read position when the chat opened: the "New" line goes above the first message after it.
    var dividerSeq: Int? { didSet { relayout() } }
    var clock = Clock(TimeZone.current) { didSet { relayout() } }

    /// Pending responses may belong to a previous membership, role or block list.
    private(set) var historyRevision = 0
    private var owner: UInt64?
    private var blockVersion: String?
    private var before: Int?
    private var hidden: [String: Int] = [:]
    private var lastSeq = 0
    private var lastActivity = Date()
    private var readSent = 0
    /// Counts what the student did to their membership. A check that started before it is out of date.
    private var actionRevision = 0
    private var sleeper: Task<Void, Never>?

    init(roomId: String) { self.roomId = roomId }

    private var base: String { "/api/chats/\(roomId)" }

    // MARK: Layout

    private func relayout() {
        var out: [ChatLine] = []
        out.reserveCapacity(messages.count)
        let now = Date()
        let firstNew = dividerSeq.flatMap { d in messages.first { $0.seq > d && $0.state == "visible" && $0.author?.isSelf != true }?.id }
        var prev: (message: ChatMessage, date: Date)?
        for m in messages {
            let date = ISO.date(m.createdAt) ?? now
            let newDay = prev.map { !clock.isSameDay($0.date, date) } ?? true
            let isNew = m.id == firstNew
            var starts = newDay || isNew || m.replyTo != nil
            if !starts, let p = prev {
                starts = p.message.author?.memberId != m.author?.memberId || m.author == nil || date.timeIntervalSince(p.date) > 300
            }
            out.append(ChatLine(message: m, day: newDay ? Self.dayLabel(date, clock: clock, now: now) : nil, isNew: isNew, startsGroup: starts, time: clock.format(date, "h:mm a")))
            prev = (m, date)
        }
        lines = out
    }

    static func dayLabel(_ d: Date, clock: Clock, now: Date = Date()) -> String {
        if clock.isSameDay(d, now) { return "Today" }
        if let y = clock.cal.date(byAdding: .day, value: -1, to: now), clock.isSameDay(d, y) { return "Yesterday" }
        let sameYear = clock.cal.component(.year, from: d) == clock.cal.component(.year, from: now)
        return clock.format(d, sameYear ? "EEE, MMM d" : "EEE, MMM d, yyyy")
    }

    /// "3:40 PM" today, "Tue, Dec 22, 3:40 PM" on another day.
    static func untilLabel(_ iso: String?, clock: Clock) -> String {
        guard let d = ISO.date(iso) else { return "" }
        return clock.format(d, clock.isSameDay(d, Date()) ? "h:mm a" : "EEE, MMM d, h:mm a")
    }

    // MARK: Loading

    private func resetHistory(clearPending: Bool) {
        historyRevision += 1
        if clearPending { pending = [] }
        messages = []
        hidden = [:]
        hasMore = false
        before = nil
        loadingOlder = false
        loaded = false
        dividerSeq = nil
        lastSeq = 0
        readSent = 0
        blockVersion = nil
    }

    private func current(_ model: AppModel, revision: Int? = nil) -> Bool {
        guard !Task.isCancelled, revision == nil || revision == historyRevision else { return false }
        guard model.api.isSignedIn, owner == model.api.sessionVersion else {
            resetHistory(clearPending: true)
            room = nil
            return false
        }
        return true
    }

    /// A failed access check must hide the transcript before any retry, even when offline.
    @discardableResult
    func lostAccess(_ failure: Error) -> Bool {
        guard let e = failure as? APIError, [401, 403, 404, 410].contains(e.status) else { return false }
        resetHistory(clearPending: true)
        room = nil
        notFound = e.status == 404 || e.status == 410
        error = e.message
        return true
    }

    func run(_ model: AppModel) async {
        if owner != model.api.sessionVersion {
            resetHistory(clearPending: true)
            room = nil
            owner = model.api.sessionVersion
        }
        var failures = 0
        while current(model) {
            // Recheck membership and the block list immediately on returning to the foreground.
            let revision = historyRevision
            do {
                try await poll(model)
                failures = 0
                offline = false
            } catch is CancellationError {
                break
            } catch {
                guard current(model, revision: revision) else { continue }
                failures += 1
                if lostAccess(error) {
                    if (error as? APIError)?.status == 403 { await refreshRoom(model) }
                } else {
                    offline = true
                }
            }
            guard current(model) else { break }
            let canRead = room?.access.canRead == true
            if canRead, !loaded { await loadLatest(model) }
            let idle = Date().timeIntervalSince(lastActivity) > 120
            let wait: Double = failures > 0 ? min(30, 3 * pow(2, Double(failures))) : (!canRead ? 20 : (idle ? 10 : 3))
            await rest(wait)
        }
    }

    /// Waits for the next check. `wake` ends the wait early.
    private func rest(_ seconds: Double) async {
        let nap = Task { _ = try? await Task.sleep(for: .seconds(seconds)) }
        sleeper = nap
        await withTaskCancellationHandler { await nap.value } onCancel: { nap.cancel() }
        if sleeper == nap { sleeper = nil }
    }

    private func wake() { sleeper?.cancel() }

    func refreshRoom(_ model: AppModel) async {
        guard current(model) else { return }
        let revision = historyRevision, actions = actionRevision
        do {
            let r: ChatRoom = try await model.api.get(base, cache: false)
            guard current(model, revision: revision), actions == actionRevision else { return }
            apply(r)
            error = nil
            notFound = false
        } catch is CancellationError {
        } catch {
            guard current(model, revision: revision), !lostAccess(error) else { return }
            if room == nil { self.error = model.handle(error) }
        }
    }

    /// A room returned by an action (request, cancel, rejoin, leave): show it, and its messages once readable.
    func adopt(_ r: ChatRoom, model: AppModel) async {
        guard current(model) else { return }
        actionRevision += 1
        lastActivity = Date()
        apply(r)
        error = nil
        notFound = false
        if r.access.canRead, !loaded { await loadLatest(model) }
        // Not at the end of a wait that began before the student rejoined or left.
        wake()
        await model.refreshSummary()
    }

    private func apply(_ r: ChatRoom) {
        if let previous = room, previous.access.canRead,
           !r.access.canRead || previous.me?.id != r.me?.id || previous.access.isModerator != r.access.isModerator {
            resetHistory(clearPending: true)
        }
        room = r
        if r.access.canRead, dividerSeq == nil { dividerSeq = r.me?.lastReadSeq ?? 0 }
    }

    private func loadLatest(_ model: AppModel) async {
        guard current(model), room?.access.canRead == true else { return }
        let revision = historyRevision
        do {
            let page: ChatPage = try await model.api.get("\(base)/messages", cache: false)
            guard current(model, revision: revision) else { return }
            dividerSeq = room?.me?.lastReadSeq ?? 0
            messages = page.messages.filter { !$0.isGone }
            before = page.messages.first?.seq
            hasMore = page.hasMore && before != nil
            blockVersion = page.blockVersion
            lastSeq = page.lastEventSeq
            loaded = true
            error = nil
            offline = false
            dropConfirmed(page.messages)
        } catch is CancellationError {
        } catch {
            guard current(model, revision: revision), !lostAccess(error) else { return }
            self.error = model.handle(error)
            offline = true
        }
    }

    private func poll(_ model: AppModel) async throws {
        let revision = historyRevision, actions = actionRevision
        guard let room else { return await refreshRoom(model) }
        if !room.access.canRead {
            let r: ChatRoom = try await model.api.get(base, cache: false)
            guard current(model, revision: revision), actions == actionRevision else { return }
            apply(r)
            return
        }
        guard loaded else { return }
        let u: ChatUpdates = try await model.api.get("\(base)/updates?since=\(lastSeq)", cache: false)
        guard current(model, revision: revision), actions == actionRevision else { return }
        apply(u.room)
        guard u.room.access.canRead, loaded else { return }
        if u.reset || u.blockVersion != blockVersion {
            resetHistory(clearPending: false)
        } else {
            merge(u.messages)
            lastSeq = u.lastEventSeq
        }
    }

    func loadOlder(_ model: AppModel) async {
        guard current(model), loaded, hasMore, !loadingOlder, let cursor = before else { return }
        let revision = historyRevision
        loadingOlder = true
        defer { if revision == historyRevision { loadingOlder = false } }
        do {
            // An older held message can be released out of order. Only a history page advances the cursor.
            let page: ChatPage = try await model.api.get("\(base)/messages?before=\(cursor)", cache: false)
            guard current(model, revision: revision) else { return }
            if page.blockVersion != blockVersion {
                resetHistory(clearPending: false)
                await loadLatest(model)
                return
            }
            merge(page.messages)
            before = page.messages.first?.seq
            hasMore = page.hasMore && (before ?? cursor) < cursor
        } catch is CancellationError {
        } catch {
            guard current(model, revision: revision), !lostAccess(error) else { return }
            model.show(model.handle(error))
        }
    }

    /// Tombstones also redact embedded quotes. Ignore a late page or POST older than a removal.
    private func merge(_ list: [ChatMessage]) {
        guard room?.access.canRead == true, !list.isEmpty else { return }
        var byId = Dictionary(uniqueKeysWithValues: messages.map { ($0.id, $0) })
        for m in list {
            guard (byId[m.id]?.changedSeq ?? 0) <= m.changedSeq, (hidden[m.id] ?? 0) < m.changedSeq else { continue }
            if m.isGone {
                hidden[m.id] = m.changedSeq
                byId[m.id] = nil
            } else {
                hidden[m.id] = nil
                byId[m.id] = m
            }
        }
        messages = byId.values.map(redacted).sorted { $0.seq < $1.seq }
        dropConfirmed(list)
    }

    private func redacted(_ message: ChatMessage) -> ChatMessage {
        guard let quote = message.replyTo, quote.available, hidden[quote.id] != nil else { return message }
        var result = message
        result.replyTo = .init(id: quote.id, name: nil, excerpt: nil, available: false)
        return result
    }

    func visibleSearchResults(_ results: [ChatMessage]) -> [ChatMessage] {
        guard room?.access.canRead == true else { return [] }
        return results.filter { !$0.isGone && hidden[$0.id] == nil }.map(redacted)
    }

    private func dropConfirmed(_ list: [ChatMessage]) {
        let keys = Set(list.compactMap(\.clientId))
        if !keys.isEmpty { pending.removeAll { keys.contains($0.clientId) } }
    }

    // MARK: Sending

    /// Returns the server's reason when it refused the message, so the text can go back in the box.
    func send(_ text: String, replyTo: ChatMessage?, model: AppModel) async -> String? {
        guard current(model), room?.access.canPost == true, loaded else { return String(localized: "This chat is read-only.") }
        let item = LocalChatMessage(clientId: LocalChatMessage.newKey(), body: text, replyToId: replyTo?.id, status: .sending)
        pending.append(item)
        return await post(item, model: model)
    }

    func retry(_ item: LocalChatMessage, model: AppModel) async {
        guard current(model), room?.access.canPost == true, loaded,
              let i = pending.firstIndex(where: { $0.clientId == item.clientId && $0.status == .failed }) else { return }
        pending[i].status = .sending
        if let refused = await post(item, model: model) { model.show(refused) }
    }

    func discard(_ item: LocalChatMessage) {
        pending.removeAll { $0.clientId == item.clientId }
    }

    private func post(_ item: LocalChatMessage, model: AppModel) async -> String? {
        lastActivity = Date()
        let revision = historyRevision
        do {
            let m: ChatMessage = try await model.api.post("\(base)/messages", ["body": item.body, "clientId": item.clientId, "replyToId": item.replyToId])
            guard current(model) else { return nil }
            if revision == historyRevision { merge([m]) }
            pending.removeAll { $0.clientId == item.clientId }
            return nil
        } catch let e as APIError where (400..<500).contains(e.status) && e.status != 408 && e.status != 429 {
            // Refused (rules, a pause, a repeat): nothing to retry.
            guard current(model), pending.contains(where: { $0.clientId == item.clientId }) else { return nil }
            pending.removeAll { $0.clientId == item.clientId }
            if lostAccess(e) {
                // The message box is gone with the transcript, so the reason is said here.
                model.show(e.message)
                await refreshRoom(model)
                wake()
                return nil
            }
            return e.message
        } catch {
            if let i = pending.firstIndex(where: { $0.clientId == item.clientId }) { pending[i].status = .failed }
            return nil
        }
    }

    // MARK: Reading and actions

    func touched() { lastActivity = Date() }

    func markRead(_ model: AppModel, retry: Bool = true) async {
        guard current(model), loaded, room?.access.canRead == true, let me = room?.me,
              let upTo = messages.last?.seq, upTo > max(me.lastReadSeq, readSent) else { return }
        let revision = historyRevision
        readSent = upTo
        struct Read: Decodable { let lastReadSeq: Int }
        do {
            let read: Read = try await model.api.post("\(base)/read", ["seq": upTo])
            guard current(model, revision: revision) else { return }
            readSent = max(readSent, read.lastReadSeq)
            await model.refreshSummary()
        } catch {
            guard revision == historyRevision, !lostAccess(error) else { return }
            guard readSent == upTo else { return }
            readSent = 0
            if retry {
                do { try await Task.sleep(for: .seconds(3)) } catch { return }
                guard current(model, revision: revision), messages.last?.seq == upTo else { return }
                await markRead(model, retry: false)
            }
        }
    }

    func remove(_ m: ChatMessage, model: AppModel) async {
        guard current(model), room?.access.canRead == true else { return }
        let revision = historyRevision
        do {
            let _: OK = try await model.api.delete("\(base)/messages/\(m.id)")
            guard current(model, revision: revision) else { return }
            hidden[m.id] = Int.max
            messages = messages.filter { $0.id != m.id }.map(redacted)
            model.show(m.author?.isSelf == true ? "Deleted" : "Removed")
        } catch is CancellationError {
        } catch { if current(model, revision: revision) { model.show(model.handle(error)) } }
    }

    func release(_ m: ChatMessage, model: AppModel) async {
        guard current(model), room?.access.isModerator == true else { return }
        do {
            let _: OK = try await model.api.post("/api/admin/chats/held/\(m.id)", ["action": "release"])
            guard current(model) else { return }
            model.show("Released")
            await reload(model)
        } catch is CancellationError {
        } catch { if current(model) { model.show(model.handle(error)) } }
    }

    func block(memberId: String, name: String, model: AppModel) async {
        guard current(model), room?.access.canRead == true else { return }
        do {
            let _: OK = try await model.api.post("\(base)/members/\(memberId)/block")
            guard current(model) else { return }
            model.show("Blocked \(name)")
            await reload(model)
        } catch is CancellationError {
        } catch { if current(model) { model.show(model.handle(error)) } }
    }

    func reload(_ model: AppModel) async {
        guard current(model) else { return }
        resetHistory(clearPending: false)
        await refreshRoom(model)
        if room?.access.canRead == true { await loadLatest(model) }
        await model.refreshSummary()
    }
}
