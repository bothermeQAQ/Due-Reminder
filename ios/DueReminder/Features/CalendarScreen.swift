import SwiftUI

struct CalendarScreen: View {
    @Environment(AppModel.self) private var model
    @State private var view = "month"
    @State private var anchor = Date()
    @State private var selected = Date()
    @State private var tasks: [TaskItem]?
    @State private var loadedRange: DateInterval?
    @State private var error: String?
    @State private var adding = false
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .subheadline) private var dayCircle: CGFloat = 30

    var body: some View {
        let clock = model.clock
        NavigationStack {
            PageList {
                WorkspaceTitle(title: clock.format(anchor, typeSize.isAccessibilitySize ? "MMM yyyy" : "MMMM yyyy"))
                    .accessibilityLabel(clock.format(anchor, "MMMM yyyy"))
                controls(clock)
                if loadedRange == range(clock) {
                    let weekTasks = TaskSections(groups: Grouping.byWeek(windows(clock), clock: clock, weeks: TermWeeks(model.term, clock: clock)))
                    if view == "week" { weekTasks }
                    switch view {
                    case "month": month(clock)
                    case "week": week(clock)
                    default: agenda(clock)
                    }
                    if view != "week" { weekTasks }
                } else {
                    LoadState(error: error, loading: true) { await load() }
                }
            }
            .workspaceNavigation(clock.format(anchor, "MMMM yyyy"), copy: copyChoices(clock)) { adding = true }
            .refreshable { await load() }
            .task(id: "\(model.revision)-\(range(clock).start.timeIntervalSinceReferenceDate)-\(view)") { await load() }
            .sheet(isPresented: $adding) { QuickAddSheet().environment(model) }
        }
    }

    // MARK: Controls

    private func controls(_ clock: Clock) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            if let term = model.term { Text(term.name).font(.drSmall).foregroundStyle(DR.ink2) }
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 6) { viewPicker; dateControls(clock) }.fixedSize(horizontal: true, vertical: false)
                VStack(alignment: .leading, spacing: 2) { viewPicker; dateControls(clock) }
            }
        }
        .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 8, trailing: 16))
        .listRowSeparator(.hidden)
    }

    private var viewPicker: some View {
        WorkspacePicker(label: "Calendar view", selection: $view, choices: [("month", "Month"), ("week", "Week"), ("agenda", "Agenda")])
    }

    private func dateControls(_ clock: Clock) -> some View {
        HStack(spacing: 0) {
            Button { step(-1, clock) } label: {
                Image(systemName: "chevron.left").frame(width: 44, height: 44)
            }
            .accessibilityLabel(view == "week" ? "Previous week" : "Previous month")
            Button("Today") { anchor = Date(); selected = Date() }
                .frame(minWidth: 44, minHeight: 44)
            Button { step(1, clock) } label: {
                Image(systemName: "chevron.right").frame(width: 44, height: 44)
            }
            .accessibilityLabel(view == "week" ? "Next week" : "Next month")
        }
        .font(.drSmall.weight(.medium))
        .buttonStyle(.borderless)
        .foregroundStyle(DR.ink2)
    }

    private func step(_ n: Int, _ clock: Clock) {
        if view == "week" {
            anchor = clock.add(days: 7 * n, to: anchor)
            selected = clock.startOfWeek(anchor)
        } else {
            anchor = clock.cal.date(byAdding: .month, value: n, to: clock.startOfMonth(anchor))!
            selected = anchor
        }
    }

    /// The days the page is about, named: a week, or a month's own days without the grid's neighbours.
    private func copyChoices(_ clock: Clock) -> [AIScopeChoice] {
        let period = view == "week" ? range(clock) : clock.cal.dateInterval(of: .month, for: anchor)!
        let first = period.start, last = clock.add(days: -1, to: period.end)
        let same = { (unit: Calendar.Component) in clock.cal.component(unit, from: first) == clock.cal.component(unit, from: last) }
        let label = same(.year)
            ? "\(clock.format(first, "MMM d")) – \(clock.format(last, same(.month) ? "d" : "MMM d"))"
            : "\(clock.format(first, "MMM d, yyyy")) – \(clock.format(last, "MMM d, yyyy"))"
        return [
            AIScopeChoice(label: label, scope: .range(from: clock.dayKey(first), to: clock.dayKey(last))),
            AIScopeChoice(label: "Today + next 7 days", scope: .next7),
            AIScopeChoice(label: "All open tasks", scope: .open),
        ]
    }

    // MARK: Data

    private func windows(_ clock: Clock) -> [TaskItem] {
        let period = view == "week" ? range(clock) : clock.cal.dateInterval(of: .month, for: anchor)!
        return (tasks ?? []).filter { task in
            guard task.isActive, task.course?.archived != true, let window = task.windowRange(in: clock) else { return false }
            return window.lowerBound < period.end && window.upperBound >= period.start
        }
    }

    private func byDay(_ clock: Clock) -> [String: [TaskItem]] {
        Dictionary(grouping: (tasks ?? []).filter { $0.eventISO != nil && $0.isActive && $0.course?.archived != true }) { t in
            t.eventDate(in: clock).map(clock.dayKey) ?? ""
        }
    }

    private func range(_ clock: Clock) -> DateInterval {
        if view == "week" {
            let s = clock.startOfWeek(anchor)
            return DateInterval(start: s, end: clock.add(days: 7, to: s))
        }
        let s = clock.startOfWeek(clock.startOfMonth(anchor))
        return DateInterval(start: s, end: clock.add(days: 42, to: s))
    }

    private func load() async {
        let clock = model.clock
        let requested = range(clock)
        error = nil
        let from = ISO.string(clock.add(days: -1, to: requested.start)).addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
        let to = ISO.string(clock.add(days: 1, to: requested.end)).addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
        do {
            let loaded: [TaskItem] = try await model.api.get("/api/tasks?status=all&sort=due_asc&from=\(from)&to=\(to)")
            try Task.checkCancellation()
            guard requested == range(model.clock) else { return }
            tasks = loaded
            loadedRange = requested
            error = nil
        } catch is CancellationError {
        } catch {
            guard !Task.isCancelled, requested == range(model.clock) else { return }
            let message = model.handle(error)
            if loadedRange == requested { model.show(message) } else { self.error = message }
        }
    }

    // MARK: Month

    @ViewBuilder private func month(_ clock: Clock) -> some View {
        let start = clock.startOfWeek(clock.startOfMonth(anchor))
        let days = (0..<42).map { clock.add(days: $0, to: start) }
        let rows = days.chunked(7).filter { row in row.contains { clock.cal.isDate($0, equalTo: anchor, toGranularity: .month) } }
        let map = byDay(clock)
        VStack(spacing: 2) {
            HStack(spacing: 0) {
                ForEach(["M", "T", "W", "T", "F", "S", "S"].enumerated().map { $0 }, id: \.offset) { _, d in
                    Text(d).font(.drMeta).foregroundStyle(DR.ink3).frame(maxWidth: .infinity)
                }
            }
            .padding(.bottom, 4)
            ForEach(rows.indices, id: \.self) { r in
                HStack(spacing: 0) {
                    ForEach(rows[r], id: \.self) { d in
                        dayCell(d, items: map[clock.dayKey(d)] ?? [], inMonth: clock.cal.isDate(d, equalTo: anchor, toGranularity: .month), clock: clock)
                    }
                }
            }
        }
        .listRowSeparator(.hidden)
        dayAgenda(selected, clock: clock, items: map[clock.dayKey(selected)] ?? [])
    }

    private func dayCell(_ d: Date, items: [TaskItem], inMonth: Bool, clock: Clock) -> some View {
        let isToday = clock.isSameDay(d, Date())
        let isSel = clock.isSameDay(d, selected)
        let now = Date()
        return Button { selected = d } label: {
            VStack(spacing: 4) {
                Text(clock.format(d, "d"))
                    .font(.drSmall.weight(isToday ? .semibold : .regular))
                    .monospacedDigit()
                    .minimumScaleFactor(0.7)
                    .lineLimit(1)
                    .foregroundStyle(isToday ? DR.bg : inMonth ? DR.ink : DR.ink3)
                    .frame(width: min(dayCircle, 42), height: min(dayCircle, 42))
                    .background(Circle().fill(isToday ? DR.exam : .clear))
                HStack(spacing: 2) {
                    ForEach(items.prefix(3)) { t in Marker(task: t, now: now) }
                    if items.count > 3 { Text("+\(items.count - 3)").font(.caption2).foregroundStyle(DR.ink2) }
                }
                .frame(height: 6)
            }
            .frame(maxWidth: .infinity)
            .frame(height: max(44, min(dayCircle, 42) + 14))
            .background(isSel ? DR.accentSoft : .clear, in: RoundedRectangle(cornerRadius: 8))
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(clock.format(d, "EEEE MMMM d")): \(items.count) item\(items.count == 1 ? "" : "s")")
        .accessibilityAddTraits(isSel ? .isSelected : [])
    }

    @ViewBuilder private func dayAgenda(_ d: Date, clock: Clock, items: [TaskItem]) -> some View {
        let weeks = TermWeeks(model.term, clock: clock)
        Section {
            if items.isEmpty {
                Text("Nothing due").font(.drSmall).foregroundStyle(DR.ink3).listRowSeparator(.hidden)
            }
            ForEach(items.sorted { ($0.eventTime ?? .distantFuture) < ($1.eventTime ?? .distantFuture) }) { t in
                TaskRow(task: t, mode: .time).listRowSeparator(.hidden)
            }
        } header: {
            HStack(spacing: 6) {
                Text(TaskItem.dayName(d, clock: clock, now: Date())).font(.drHeading).foregroundStyle(DR.ink)
                Text([clock.format(d, "MMM d"), weeks.label(for: d, clock: clock)].compactMap { $0 }.joined(separator: " · ")).font(.drMeta).foregroundStyle(DR.ink3)
            }
            .textCase(nil)
            .padding(.top, 8)
        }
        .listSectionSeparator(.hidden)
    }

    // MARK: Week and agenda

    @ViewBuilder private func week(_ clock: Clock) -> some View {
        let start = clock.startOfWeek(anchor)
        let map = byDay(clock)
        ForEach(0..<7, id: \.self) { i in
            let d = clock.add(days: i, to: start)
            dayAgenda(d, clock: clock, items: map[clock.dayKey(d)] ?? [])
        }
    }

    @ViewBuilder private func agenda(_ clock: Clock) -> some View {
        let list = (tasks ?? []).filter { t in
            guard let d = t.eventDate(in: clock) else { return false }
            return clock.cal.isDate(d, equalTo: anchor, toGranularity: .month) && t.isActive && t.course?.archived != true
        }
        if tasks != nil && list.isEmpty && windows(clock).isEmpty {
            Text("Nothing this month").font(.drBody).foregroundStyle(DR.ink2).listRowSeparator(.hidden)
        }
        TaskSections(groups: Grouping.byDay(list, clock: clock), mode: .time)
    }
}

/// Day marker: exams are small diamonds, so a course colour is never mistaken for an exam.
struct Marker: View {
    let task: TaskItem
    let now: Date

    var body: some View {
        let tone = task.tone(now)
        let color: Color = tone == .overdue ? DR.danger : tone == .exam ? DR.exam : [.done, .past, .inactive].contains(tone) ? DR.lineStrong : DR.course(task.course?.color)
        if tone == .exam {
            Rectangle().fill(color).frame(width: 5, height: 5).rotationEffect(.degrees(45))
        } else {
            Circle().fill(color).frame(width: 5, height: 5)
        }
    }
}

extension Array {
    func chunked(_ size: Int) -> [[Element]] {
        stride(from: 0, to: count, by: size).map { Array(self[$0..<Swift.min($0 + size, count)]) }
    }
}
