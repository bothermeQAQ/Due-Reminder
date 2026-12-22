import SwiftUI

struct MoreView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.openURL) private var openURL
    @State private var path: [String] = DebugLaunch.page.map { [$0] } ?? []

    var body: some View {
        NavigationStack(path: $path) {
            PageList {
                WorkspaceTitle(title: "More")
                if let me = model.me {
                    VStack(alignment: .leading, spacing: 3) {
                        let name = me.name?.trimmingCharacters(in: .whitespaces).nilIfEmpty
                        Text(me.isDemo ? "Sample workspace" : (name ?? me.email)).font(.drBody.weight(.semibold))
                        if !me.isDemo, name != nil {
                            Text(me.email).font(.drSmall).foregroundStyle(DR.ink2)
                        }
                    }
                    .padding(.vertical, 4)
                }
                Section {
                    NavigationLink { ReviewListView() } label: {
                        row("Review", "tray.and.arrow.down", badge: model.summary?.review ?? 0, tone: DR.warn).tourTarget("review")
                    }
                    NavigationLink { SourcesView() } label: {
                        row("Sources", "point.3.connected.trianglepath.dotted", badge: model.summary?.sourceProblems.count ?? 0, tone: DR.danger).tourTarget("sources")
                    }
                    NavigationLink { NotificationsView() } label: {
                        row("Notifications", "bell", badge: model.summary?.unread ?? 0, tone: DR.accent)
                    }
                    if model.me?.isDemo == false {
                        NavigationLink { ClassChatsView() } label: {
                            row("Class chats", "bubble.left.and.bubble.right", badge: model.summary?.chatUnread ?? 0, tone: DR.accent).tourTarget("chats")
                        }
                    }
                }
                Section("Courses") {
                    ForEach(model.activeCourses) { c in
                        NavigationLink { CourseTasksView(course: c) } label: {
                            HStack(spacing: 10) {
                                CourseDot(color: c.color, size: 10)
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(c.code).font(.drBody)
                                    if let n = c.name { Text(n).font(.drMeta).foregroundStyle(DR.ink3).lineLimit(1) }
                                }
                                Spacer()
                                if c.openCount > 0 { Text("\(c.openCount)").font(.drMeta).foregroundStyle(DR.ink3).monospacedDigit() }
                            }
                        }
                    }
                    if model.activeCourses.isEmpty {
                        Text("No courses").font(.drSmall).foregroundStyle(DR.ink3)
                    }
                    let finished = model.courses.filter { $0.archived || $0.hidden }
                    if !finished.isEmpty {
                        DisclosureGroup("Finished courses (\(finished.count))") {
                            ForEach(finished) { c in
                                NavigationLink { CourseTasksView(course: c) } label: {
                                    HStack(spacing: 10) {
                                        CourseDot(color: c.color, size: 10)
                                        Text(c.code).font(.drBody).foregroundStyle(DR.ink2)
                                    }
                                }
                            }
                        }
                        .font(.drSmall)
                        .foregroundStyle(DR.ink2)
                    }
                }
                Section {
                    NavigationLink { SettingsView() } label: { row("Settings", "gearshape") }
                }
            }
            .workspaceNavigation("More")
            .refreshable { await model.changed() }
            .navigationDestination(for: String.self) { page in
                switch page {
                case "review": ReviewListView()
                case "sources": SourcesView()
                case "notifications": NotificationsView()
                case "chats": ClassChatsView()
                case let p where p.hasPrefix("chat:"): ChatRoomView(roomId: String(p.dropFirst(5)))
                default: SettingsView()
                }
            }
        }
    }

    private func row(_ title: String, _ icon: String, badge: Int = 0, tone: Color = DR.accent) -> some View {
        HStack(spacing: 12) {
            Image(systemName: icon).foregroundStyle(DR.accent).frame(width: 24)
            Text(title).foregroundStyle(DR.ink)
            Spacer()
            if badge > 0 {
                Text("\(badge)").font(.drMeta.weight(.semibold)).monospacedDigit()
                    .padding(.horizontal, 7).padding(.vertical, 2)
                    .background(tone.opacity(0.14), in: Capsule())
                    .foregroundStyle(tone)
            }
        }
    }
}

// MARK: - Review

struct ReviewListView: View {
    @Environment(AppModel.self) private var model
    @State private var batches: [ImportBatch]?
    @State private var error: String?
    @State private var importing = false

    var body: some View {
        PageList {
            if let batches {
                let pending = batches.filter { $0.status == "pending_review" }
                if pending.isEmpty {
                    Text("Nothing to review").font(.drBody).foregroundStyle(DR.ink2).padding(.vertical, 20).listRowSeparator(.hidden)
                }
                ForEach(pending) { b in
                    NavigationLink { ReviewBatchView(batchId: b.id) } label: {
                        VStack(alignment: .leading, spacing: 3) {
                            Text(b.label).font(.drBody.weight(.medium)).lineLimit(2)
                            Text("\(SourceNames.name(b.sourceType)) · \(b.counts.total) item\(b.counts.total == 1 ? "" : "s") · \(Relative.ago(b.createdAt))")
                                .font(.drMeta).foregroundStyle(DR.ink3)
                        }
                    }
                    .listRowSeparatorTint(DR.line)
                }
            } else {
                LoadState(error: error, loading: true) { await load() }
            }
        }
        .navigationTitle("Review")
        .toolbar {
            ToolbarItem(placement: .primaryAction) { Button("Import") { importing = true } }
        }
        .sheet(isPresented: $importing) { ImportSheet().environment(model) }
        .refreshable { await load() }
        .task(id: model.revision) { await load() }
    }

    private func load() async {
        do { batches = try await model.api.get("/api/imports?status=pending_review"); error = nil }
        catch is CancellationError {}
        catch { self.error = model.handle(error) }
    }
}

struct ReviewBatchView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let batchId: String
    /// Inside an import sheet: close the whole sheet when done, not just this page.
    var onFinish: (() -> Void)? = nil
    @State private var batch: ImportBatch?
    @State private var error: String?
    @State private var busy = false

    private static let actions: [String: (String, Color)] = [
        "create": ("New task", DR.accentText), "update": ("Updates a task you have", DR.warn), "merge": ("Same as a task you have", DR.ink3),
        "duplicate": ("Already imported", DR.ink3), "conflict": ("Disagrees with a task you have", DR.warn), "cancel": ("Cancels a task", DR.danger),
        "skip": ("Skipped", DR.ink3), "invalid": ("Not usable", DR.danger),
    ]

    var body: some View {
        PageList {
            if let b = batch {
                VStack(alignment: .leading, spacing: 10) {
                    Text("\(SourceNames.name(b.sourceType)) · \(b.items?.count ?? 0) \((b.items?.count ?? 0) == 1 ? "item" : "items")").font(.drSmall).foregroundStyle(DR.ink2)
                    HStack {
                        // One item has its own checkbox; all/none is for several.
                        if (b.items?.count ?? 0) > 1 {
                            Button("Include all") { Task { await decideAll("accepted") } }.buttonStyle(.drSecondary)
                            Button("Include none") { Task { await decideAll("rejected") } }.buttonStyle(.drSecondary)
                        }
                        Spacer()
                        Button("Discard") { Task { await discard() } }.buttonStyle(.dr(.danger))
                    }
                    .font(.drSmall)
                }
                .listRowSeparator(.hidden)
                ForEach(b.items ?? []) { item in itemRow(item) }
            } else {
                LoadState(error: error, loading: true) { await load() }
            }
        }
        .navigationTitle(batch?.label ?? "Review")
        .navigationBarTitleDisplayMode(.inline)
        .safeAreaInset(edge: .bottom) {
            if let items = batch?.items {
                let n = items.filter { $0.decision == "accepted" }.count
                VStack(spacing: 6) {
                    if items.count > 1 { Text("\(n) of \(items.count) included").font(.drMeta).foregroundStyle(DR.ink3) }
                    Button(n == 0 ? "Nothing to add" : "Add \(n) to my tasks") { Task { await commit() } }
                        .buttonStyle(.dr(.primary, full: true))
                        .disabled(n == 0 || busy)
                }
                .padding(.horizontal, 16).padding(.vertical, 10)
                .background(.bar)
            }
        }
        .task { await load() }
    }

    private func itemRow(_ item: ImportItem) -> some View {
        let c = item.candidate
        let clock = model.clock
        let on = item.decision == "accepted"
        let action = item.previewAction.flatMap { Self.actions[$0] }
        // As the web says it (review/[id]/page.tsx): an exam's stated time, else the deadline, else the day
        // or the week the source gives. Never a time or a day it doesn't state.
        let when: String = {
            if ["exam", "midterm", "final", "quiz"].contains(c.type), !c.allDay, let start = ISO.date(c.startAt) {
                return clock.full(start) + (ISO.date(c.endAt).map { "–" + clock.time($0) } ?? "")
            }
            if let due = ISO.date(c.dueAt) {
                return "Due " + clock.deadline(due, allDay: c.allDay, zone: c.timezone) + (c.allDay ? " (no time given)" : "")
            }
            if let start = ISO.date(c.startAt) {
                let days = c.timezone.flatMap { TimeZone(identifier: $0) }.map { Clock($0) } ?? clock
                let first = days.full(start, allDay: true)
                let last = ISO.date(c.endAt).map { days.full($0, allDay: true) } ?? first
                return first == last ? "\(first) (no time given)" : "\(c.dateText ?? "Window"): \(first) – \(last)"
            }
            return c.dateText ?? "No date yet"
        }()
        return Button { Task { await decide(item, on ? "rejected" : "accepted") } } label: {
            HStack(alignment: .top, spacing: 12) {
                Image(systemName: on ? "checkmark.square.fill" : "square")
                    .font(.title3)
                    .foregroundStyle(on ? DR.accent : DR.lineStrong)
                VStack(alignment: .leading, spacing: 4) {
                    Text(c.title).font(.drBody.weight(.medium)).foregroundStyle(on ? DR.ink : DR.ink3)
                    Text([c.courseCode, c.type.capitalized].compactMap { $0 }.joined(separator: " · ")).font(.drMeta).foregroundStyle(DR.ink3)
                    Text(when).font(.drSmall).foregroundStyle(DR.ink2).monospacedDigit()
                    Text(c.evidence).font(.drSmall).foregroundStyle(DR.ink2).lineLimit(4)
                        .padding(.leading, 10)
                        .overlay(alignment: .leading) { Rectangle().fill(DR.lineStrong.opacity(0.6)).frame(width: 2) }
                    // Less a reason that only repeats a "TBD" date line, as on the web.
                    ForEach(c.warnings.filter { when != "TBD" || $0 != "Date marked TBD/TBA in the source." }, id: \.self) { w in Text(w).font(.drMeta).foregroundStyle(DR.warn) }
                    Text([on ? (action?.0 ?? item.previewNote) : "Not included", c.page.map { "Page \($0)" }, "\(Int((c.confidence * 100).rounded()))% sure"].compactMap { $0 }.joined(separator: " · "))
                        .font(.drMeta).foregroundStyle(on ? (action?.1 ?? DR.ink3) : DR.ink3)
                }
            }
        }
        .buttonStyle(.plain)
        .listRowSeparatorTint(DR.line)
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    private func load() async {
        do { batch = try await model.api.get("/api/imports/\(batchId)"); error = nil }
        catch is CancellationError {}
        catch { self.error = model.handle(error) }
    }

    private func decide(_ item: ImportItem, _ decision: String) async {
        if let i = batch?.items?.firstIndex(where: { $0.id == item.id }) { batch?.items?[i].decision = decision }
        do { let _: OK = try await model.api.patch("/api/imports/\(batchId)/items/\(item.id)", ["decision": decision]) }
        catch { model.show(model.handle(error)); await load() }
    }

    private func finish() {
        if let onFinish { onFinish() } else { dismiss() }
    }

    private func decideAll(_ decision: String) async {
        do { let _: OK = try await model.api.post("/api/imports/\(batchId)/decide-all", ["decision": decision]); await load() }
        catch { model.show(model.handle(error)) }
    }

    private func commit() async {
        busy = true
        defer { busy = false }
        do {
            let _: OK = try await model.api.post("/api/imports/\(batchId)/commit", timeout: APIClient.slow)
            model.show("Added")
            await model.changed()
            finish()
        } catch { model.show(model.handle(error)) }
    }

    private func discard() async {
        do {
            let _: OK = try await model.api.post("/api/imports/\(batchId)/discard")
            model.show("Import discarded")
            await model.changed()
            finish()
        } catch { model.show(model.handle(error)) }
    }
}

// MARK: - Notifications

struct NotificationsView: View {
    @Environment(AppModel.self) private var model
    @State private var list: NotificationList?
    @State private var error: String?
    @State private var route: String?

    var body: some View {
        PageList {
            if let list {
                if list.items.isEmpty {
                    Text("No notifications").font(.drBody).foregroundStyle(DR.ink2).listRowSeparator(.hidden)
                }
                ForEach(list.items) { n in
                    Button { Task { await open(n) } } label: {
                        HStack(alignment: .top, spacing: 10) {
                            Circle().fill(n.readAt == nil ? DR.exam : .clear).frame(width: 8, height: 8).padding(.top, 6)
                            VStack(alignment: .leading, spacing: 3) {
                                Text(n.title).font(.drBody.weight(n.readAt == nil ? .medium : .regular)).foregroundStyle(DR.ink)
                                Text(n.body).font(.drSmall).foregroundStyle(DR.ink2).lineLimit(3)
                                Text(Relative.ago(n.createdAt)).font(.drMeta).foregroundStyle(DR.ink3)
                            }
                        }
                    }
                    .buttonStyle(.plain)
                    .listRowSeparatorTint(DR.line)
                }
            } else {
                LoadState(error: error, loading: true) { await load() }
            }
        }
        .navigationTitle("Notifications")
        .navigationDestination(item: $route) { r in
            switch r {
            case "review": ReviewListView()
            case "settings": SettingsView()
            case let r where r.hasPrefix("chat:"): ChatRoomView(roomId: String(r.dropFirst(5)))
            default: SourcesView()
            }
        }
        .toolbar {
            if (list?.unread ?? 0) > 0 {
                ToolbarItem(placement: .primaryAction) {
                    Button("Mark all read") { Task { let _: OK? = try? await model.api.post("/api/notifications/read", ["id": "all"]); await model.changed() } }
                }
            }
        }
        .refreshable { await load() }
        .task(id: model.revision) { await load() }
    }

    private func load() async {
        do { list = try await model.api.get("/api/notifications"); error = nil }
        catch is CancellationError {}
        catch { self.error = model.handle(error) }
    }

    private func open(_ n: NotificationItem) async {
        if n.readAt == nil {
            let _: OK? = try? await model.api.post("/api/notifications/read", ["id": n.id])
            await model.refreshSummary()
            await load()
        }
        // Alerts about a task open it; alerts about a source or an import open that page.
        if let id = n.taskId { model.openTaskId = id; return }
        let url = n.url ?? ""
        if url.hasPrefix("/chats/"), let id = url.dropFirst("/chats/".count).split(separator: "?").first, !id.isEmpty { route = "chat:\(id)" }
        else if url.hasPrefix("/review") { route = "review" }
        else if url.hasPrefix("/sources") { route = "sources" }
        else if url.hasPrefix("/settings") { route = "settings" }
    }
}

private extension String {
    var nilIfEmpty: String? { isEmpty ? nil : self }
}
