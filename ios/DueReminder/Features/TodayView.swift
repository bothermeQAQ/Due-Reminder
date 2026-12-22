import SwiftUI

struct TodayView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @State private var data: Dashboard?
    @State private var error: String?
    @State private var adding = false
    @State private var path: [String] = []
    @State private var now = Date()

    var body: some View {
        NavigationStack(path: $path) {
            PageList {
                WorkspaceTitle(title: "Today")
                header
                if let d = data { content(d) } else { LoadState(error: error, loading: true, retry: load) }
            }
            .workspaceNavigation("Today", copy: [
                AIScopeChoice(label: "Today", scope: .today),
                AIScopeChoice(label: "Today + next 7 days", scope: .next7),
                AIScopeChoice(label: "All open tasks", scope: .open),
            ], add: horizontalSizeClass == .regular ? { adding = true } : nil)
            .refreshable { await load() }
            .onChange(of: path.isEmpty, initial: true) { _, top in Tour.shared.todayOnTop = top }
            .task(id: model.revision) { await load() }
            .sheet(isPresented: $adding) { QuickAddSheet().environment(model) }
            .navigationDestination(for: String.self) { route in
                switch route {
                case "review": ReviewListView()
                case "settings": SettingsView()
                default: SourcesView()
                }
            }
        }
    }

    @ViewBuilder private var header: some View {
        let clock = model.clock
        let week: String? = data?.term.flatMap { $0.inFinals ? "Finals week" : $0.week.map { "Week \($0)" } }
        VStack(alignment: .leading, spacing: 14) {
            Text([clock.format(now, typeSize.isAccessibilitySize ? "EEE, MMM d" : "EEEE, MMMM d"), week].compactMap { $0 }.joined(separator: " · "))
                .font(.drSmall).foregroundStyle(DR.ink2)
            Button { adding = true } label: {
                HStack(spacing: 10) {
                    Image(systemName: "plus").foregroundStyle(DR.accentText)
                    Text("Add a task").foregroundStyle(DR.ink3)
                    Spacer()
                }
                .font(.drBody)
                .padding(.horizontal, 14)
                .frame(minHeight: 44)
                .background(DR.surface2, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            }
            .buttonStyle(.plain)
            .tourTarget("add")
        }
        .listRowSeparator(.hidden)
        .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 6, trailing: 16))
    }

    @ViewBuilder private func content(_ d: Dashboard) -> some View {
        attention(d)
        let groups = groups(d)
        if d.overdue.isEmpty && d.today.isEmpty && d.week.isEmpty && d.needsDate.isEmpty && d.completed.isEmpty && d.past.isEmpty && (d.windows ?? []).isEmpty {
            let hasSources = d.sources.contains { $0.status == "connected" || $0.status == "syncing" }
            VStack(alignment: .leading, spacing: 12) {
                Text(hasSources ? "Nothing due this week" : "No deadlines yet")
                    .font(.drBody).foregroundStyle(DR.ink2)
                // "Continue setup" below already lists each way to add one.
                if !hasSources && setupSteps(d).isEmpty {
                    NavigationLink(value: "sources") { Text("Connect a source") }
                        .buttonStyle(.drPrimary)
                }
            }
            .padding(.vertical, 20)
            .listRowSeparator(.hidden)
        } else {
            TaskSections(groups: groups, mode: .time, now: now)
        }
        exams(d)
        changes(d)
        sources(d)
        setup(d)
    }

    /// New accounts: the web's "Continue setup" steps, each opening the matching page here.
    @ViewBuilder private func setup(_ d: Dashboard) -> some View {
        let steps = setupSteps(d)
        if !steps.isEmpty {
            Section {
                ForEach(steps) { step in
                    NavigationLink(value: ["term": "settings", "import": "review"][step.id] ?? "sources") {
                        HStack(spacing: 10) {
                            Circle().strokeBorder(DR.lineStrong, lineWidth: 1.2).frame(width: 9, height: 9)
                            Text(step.label).font(.drSmall).foregroundStyle(DR.ink2)
                        }
                    }
                    .listRowSeparator(.hidden)
                }
            } header: { MarginHeading(text: "Continue setup") }
            .listSectionSeparator(.hidden)
        }
    }

    private func setupSteps(_ d: Dashboard) -> [Dashboard.Setup] {
        // On iPhone, reminders come from this phone, so the web's "turn on email or push" step doesn't apply.
        d.user.isDemo ? [] : d.setup.filter { !$0.done && $0.id != "notify" }
    }

    private func groups(_ d: Dashboard) -> [TaskGroup] {
        var g: [TaskGroup] = []
        if !d.overdue.isEmpty { g.append(TaskGroup(id: "overdue", label: "Overdue", tone: .danger, items: d.overdue)) }
        let anythingElse = !(d.overdue.isEmpty && d.week.isEmpty)
        g.append(TaskGroup(id: "today", label: "Today", items: d.today, emptyText: anythingElse ? "Nothing due today" : nil))
        g += Grouping.byDay(d.week, clock: model.clock, now: now)
        g += Grouping.byWeek(d.windows ?? [], clock: model.clock, weeks: TermWeeks(model.term, clock: model.clock), now: now)
        if !d.needsDate.isEmpty { g.append(TaskGroup(id: "nodate", label: "No date yet", items: d.needsDate, collapsed: d.needsDate.count > 3)) }
        if !d.completed.isEmpty { g.append(TaskGroup(id: "done", label: "Done recently", items: d.completed, collapsed: true)) }
        if !d.past.isEmpty { g.append(TaskGroup(id: "past", label: "Past, status unknown", sub: "older than 2 weeks", items: d.past, collapsed: true)) }
        return g
    }

    @ViewBuilder private func attention(_ d: Dashboard) -> some View {
        if let c = d.conflicts.first {
            Button { model.openTaskId = c.taskId } label: {
                HStack(spacing: 8) {
                    Circle().fill(DR.warn).frame(width: 6, height: 6)
                    Text(d.conflicts.count == 1 ? "Two sources disagree" : "\(d.conflicts.count) disagreements between sources").fontWeight(.medium)
                    Text("· \(c.taskTitle ?? "")").foregroundStyle(DR.ink2).lineLimit(1)
                    Spacer()
                    Text("Decide").fontWeight(.semibold)
                }
                .font(.drSmall).foregroundStyle(DR.warn)
            }
            .listRowSeparator(.hidden)
        }
        if d.pendingReviewItems > 0 {
            Button { path.append("review") } label: {
                HStack(spacing: 8) {
                    Circle().fill(DR.warn).frame(width: 6, height: 6)
                    Text("Review \(d.pendingReviewItems) imported item\(d.pendingReviewItems == 1 ? "" : "s")")
                    Image(systemName: "arrow.right").imageScale(.small)
                }
                .font(.drSmall.weight(.medium)).foregroundStyle(DR.warn)
            }
            .buttonStyle(.plain)
            .frame(minHeight: 44, alignment: .leading)
            .listRowInsets(EdgeInsets(top: 0, leading: 24, bottom: 0, trailing: 16))
            .listRowSeparator(.hidden)
        }
    }

    @ViewBuilder private func exams(_ d: Dashboard) -> some View {
        if !d.exams.isEmpty {
            Section {
                ForEach(d.exams.prefix(6)) { t in
                    let clock = model.clock
                    let p = t.dueParts(clock, now: now)
                    let days = t.eventDate(in: clock).map { clock.days(from: now, to: $0) } ?? 0
                    Button { model.openTaskId = t.id } label: {
                        VStack(alignment: .leading, spacing: 3) {
                            HStack(alignment: .firstTextBaseline) {
                                Text(t.title).font(.drBody).foregroundStyle(DR.ink).lineLimit(1)
                                Spacer()
                                Text(days == 0 ? "today" : days == 1 ? "tomorrow" : "in \(days) days")
                                    .font(.caption.weight(.medium)).monospacedDigit()
                                    .padding(.horizontal, 6).padding(.vertical, 2)
                                    .background(DR.examSoft, in: RoundedRectangle(cornerRadius: 4)).foregroundStyle(DR.exam)
                            }
                            HStack(spacing: 5) {
                                CourseDot(color: t.course?.color, size: 7)
                                Text([t.course?.code ?? "No course", p.day, p.time].filter { !$0.isEmpty }.joined(separator: " · "))
                            }
                            .font(.drMeta).foregroundStyle(DR.ink3)
                        }
                    }
                    .buttonStyle(.plain)
                    .listRowSeparator(.hidden)
                }
            } header: { MarginHeading(text: "Exams ahead") }
            .listSectionSeparator(.hidden)
        }
    }

    @ViewBuilder private func changes(_ d: Dashboard) -> some View {
        let byTask = Dictionary(grouping: d.recentChanges, by: \.taskId)
        let order = d.recentChanges.map(\.taskId).reduce(into: [String]()) { if !$0.contains($1) { $0.append($1) } }
        if !order.isEmpty {
            Section {
                ForEach(order.prefix(5), id: \.self) { id in
                    let list = byTask[id] ?? []
                    Button { model.openTaskId = id } label: {
                        VStack(alignment: .leading, spacing: 3) {
                            Text(list.first?.taskTitle ?? "").font(.drBody.weight(.medium)).foregroundStyle(DR.ink)
                            ForEach(list) { c in
                                Text(changeText(c)).font(.drMeta).foregroundStyle(DR.warn).monospacedDigit()
                            }
                        }
                    }
                    .buttonStyle(.plain)
                    .listRowSeparator(.hidden)
                }
            } header: { MarginHeading(text: "Recent changes") }
            .listSectionSeparator(.hidden)
        }
    }

    @ViewBuilder private func sources(_ d: Dashboard) -> some View {
        let connected = d.sources.filter { ["connected", "syncing", "error", "authorization_required"].contains($0.status) }
        if !connected.isEmpty {
            Section {
                ForEach(connected, id: \.kind) { s in
                    let tone: StatusLine.Tone = s.status == "error" || s.status == "authorization_required" ? .error : s.status == "syncing" || s.lastSyncedAt == nil ? .info : .ok
                    let text = s.status == "syncing" ? " · syncing" : s.status == "authorization_required" ? " — needs you to sign in again" : s.status == "error" ? " — couldn’t sync" : s.lastSyncedAt != nil ? " · synced \(Relative.ago(s.lastSyncedAt))" : " · not synced yet"
                    StatusLine(tone: tone, text: s.name + text).listRowSeparator(.hidden)
                }
            } header: { MarginHeading(text: "Sources") }
            .listSectionSeparator(.hidden)
        }
    }

    /// "Due Tue Dec 1 → Wed Dec 2", or "Late deadline set: Thu Dec 3" (as on the web).
    private func changeText(_ c: DashboardChange) -> String {
        let clock = model.clock
        if c.field == "lifecycle" { return c.newValue == "cancelled" ? "Cancelled" : c.newValue == "removed_at_source" ? "Removed at the source" : "Restored" }
        let what = c.field == "late_due_at" ? "Late deadline" : "Due date"
        let oldAllDay = c.oldAllDay == true, newAllDay = c.newAllDay == true
        let fmt = { (s: String?, allDay: Bool) -> String in ISO.date(s).map { clock.deadline($0, allDay: allDay, zone: c.timezone, now: now) } ?? (s ?? (c.field.hasSuffix("_at") ? "no date" : "none")) }
        if c.oldValue == nil, c.newValue != nil { return "\(what) set: \(fmt(c.newValue, newAllDay))" }
        if c.newValue == nil { return "\(what) removed" }
        // A date with no time is named by its day where the task is; a stated time where the student is.
        let zoned = { (allDay: Bool) -> Clock in allDay ? (c.timezone.flatMap { TimeZone(identifier: $0) }.map { Clock($0) } ?? clock) : clock }
        if let a = ISO.date(c.oldValue), let b = ISO.date(c.newValue), oldAllDay == newAllDay,
           zoned(oldAllDay).format(a, "yyyy HH:mm") == zoned(newAllDay).format(b, "yyyy HH:mm") {
            return "\(what) · \(zoned(oldAllDay).format(a, "MMM d")) → \(zoned(newAllDay).format(b, newAllDay ? "MMM d" : "MMM d, h:mm a"))"
        }
        return "\(c.field == "late_due_at" ? "Late deadline" : "Due") \(fmt(c.oldValue, oldAllDay)) → \(fmt(c.newValue, newAllDay))"
    }

    private func load() async {
        now = Date()
        if model.me == nil { try? await model.loadShared() }
        do {
            let d: Dashboard = try await model.api.get("/api/dashboard?windows=1")
            if data == nil, DebugLaunch.openFirstTask, let first = (d.today + d.week + d.overdue).first { model.openTaskId = first.id }
            data = d
            error = nil
        } catch is CancellationError {
        } catch {
            // Keep what's on screen; say the refresh failed.
            if data == nil { self.error = model.handle(error) } else { model.show(model.handle(error)) }
        }
    }
}
