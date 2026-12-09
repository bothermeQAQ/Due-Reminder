import SwiftUI

struct LogoMark: View {
    var size: CGFloat = 28
    var body: some View {
        Image("Mark").resizable().scaledToFit().frame(width: size, height: size).accessibilityHidden(true)
    }
}

struct CourseDot: View {
    var color: String?
    var size: CGFloat = 8
    var body: some View {
        Circle().fill(DR.course(color)).frame(width: size, height: size).accessibilityHidden(true)
    }
}

/// The round checkbox (src/components/tasks/CheckCircle.tsx).
struct CheckCircle: View {
    var done: Bool
    var exam = false
    var label: String
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            ZStack {
                Circle()
                    .strokeBorder(done ? DR.leaf : exam ? DR.exam : DR.lineStrong, lineWidth: 1.5)
                    .background(Circle().fill(done ? DR.leaf : Color.clear))
                if done {
                    Image(systemName: "checkmark").font(.system(size: 11, weight: .bold)).foregroundStyle(DR.leafInk)
                }
            }
            .frame(width: 22, height: 22)
            .frame(width: 44, height: 44)
            .contentShape(Rectangle())
            .animation(.snappy(duration: 0.18), value: done)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityValue(done ? "Done" : "Not done")
        .accessibilityHint(done ? "Marks it not done" : "Marks it done")
    }
}

extension Tone {
    var color: Color {
        switch self {
        case .overdue: DR.danger
        case .soon: DR.accentText
        case .exam: DR.exam
        case .normal: DR.ink2
        case .done, .past, .inactive: DR.ink3
        }
    }
}

extension TaskItem.NoteTone {
    var color: Color {
        switch self {
        case .danger: DR.danger
        case .warn: DR.warn
        case .exam: DR.exam
        case .plain: DR.ink3
        }
    }
}

/// How much of the date a row shows: just the time under a day heading, or the day as well.
/// time: the heading names the day. week: it names the week, which a week-only task needs no more of.
enum DateMode { case time, day, week }

/// One task line (src/components/tasks/TaskLine.tsx): check, title, then when · course · note.
struct TaskRow: View {
    @Environment(AppModel.self) private var model
    let task: TaskItem
    var mode: DateMode = .day
    var now = Date()

    var body: some View {
        let done = model.isDone(task)
        HStack(alignment: .top, spacing: 2) {
            CheckCircle(done: done, exam: task.isExamLike, label: task.title) {
                Task { await model.setDone(task, !done) }
            }
            .padding(.leading, -10)
            .padding(.top, -10)
            Button { model.openTaskId = task.id } label: {
                VStack(alignment: .leading, spacing: 3) {
                    Text(task.title)
                        .font(.drTask)
                        .foregroundStyle(done || !task.isActive ? DR.ink3 : DR.ink)
                        .strikethrough(done || task.lifecycle == "cancelled", color: DR.ink3)
                        .fixedSize(horizontal: false, vertical: true)
                    meta(done: done).font(.drMeta).fixedSize(horizontal: false, vertical: true)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityHint("Opens details")
        }
    }

    /// One wrapping line of text, so large text sizes never cut it off.
    private func meta(done: Bool) -> Text {
        let clock = model.clock
        var shown = task
        if done != task.isComplete { shown.status = done ? "done" : "open" }
        let tone = shown.tone(now)
        let parts = task.dueParts(clock, now: now)
        // Under a day heading, a date with no time says so, as on the web.
        let noTime = mode == .time && parts.time.isEmpty && task.eventTime != nil
        let when = mode == .time
            ? (parts.time.isEmpty ? (noTime ? "No time" : parts.day) : parts.time)
            : mode == .week ? ""
            : [parts.day, parts.time].filter { !$0.isEmpty }.joined(separator: " · ")
        var pieces: [Text] = []
        if !when.isEmpty { pieces.append(Text(when).foregroundStyle(noTime ? DR.ink3 : tone.color).monospacedDigit()) }
        if let c = task.course {
            pieces.append(Text(Image(systemName: "circle.fill")).font(.system(size: 7)).foregroundStyle(DR.course(c.color)).baselineOffset(1) + Text("\u{00A0}" + c.code.replacingOccurrences(of: " ", with: "\u{00A0}")).foregroundStyle(DR.ink3))
        }
        if task.isExamLike && tone != .done {
            pieces.append(Text(task.type == "quiz" ? "Quiz" : task.type.capitalized).foregroundStyle(DR.exam).fontWeight(.medium))
        }
        if task.requirement == "optional" && !done { pieces.append(Text("Optional").foregroundStyle(DR.ink3)) }
        // The red date (or the Overdue heading) already says it; other notes still show.
        if let note = task.exceptionNote(clock, now: now), note.text != "Overdue", !(done && note.tone == .danger) {
            pieces.append(Text(note.text).foregroundStyle(note.tone.color))
        }
        return pieces.enumerated().reduce(Text("")) { acc, item in item.offset == 0 ? item.element : acc + Text("   ") + item.element }
    }
}

/// Grouped task sections with collapsible headings and swipe actions, shared by Today, Upcoming,
/// Tasks and course pages.
struct TaskSections: View {
    @Environment(AppModel.self) private var model
    let groups: [TaskGroup]
    var mode: DateMode = .day
    var now = Date()
    @State private var toggled: Set<String> = []

    var body: some View {
        ForEach(groups) { g in
            let collapsed = g.collapsed != toggled.contains(g.id)
            Section {
                if !collapsed {
                    if g.items.isEmpty, let empty = g.emptyText {
                        Text(empty).font(.drSmall).foregroundStyle(DR.ink3).listRowSeparator(.hidden)
                    }
                    ForEach(g.items) { t in
                        // Under a day heading the time is enough; overdue, undated and done lists need the day.
                        TaskRow(task: t, mode: (t.windowEnd.map { e in g.weekEnd.map { e <= $0 } ?? false } ?? false) ? .week : t.windowStart == nil && mode == .time && !["overdue", "nodate", "done", "past"].contains(g.id) ? .time : .day, now: now)
                            .listRowInsets(EdgeInsets(top: 7, leading: 24, bottom: 7, trailing: 16))
                            .listRowSeparator(.hidden)
                            .listRowBackground(DR.bg)
                            .swipeActions(edge: .leading, allowsFullSwipe: true) {
                                let done = model.isDone(t)
                                Button { Task { await model.setDone(t, !done) } } label: {
                                    Label(done ? "Reopen" : "Done", systemImage: done ? "arrow.uturn.backward" : "checkmark")
                                }
                                .tint(DR.leaf)
                            }
                            .swipeActions(edge: .trailing) {
                                Button(role: .destructive) { Task { await model.delete(t) } } label: { Label("Delete", systemImage: "trash") }
                            }
                    }
                }
            } header: {
                Button {
                    if toggled.contains(g.id) { toggled.remove(g.id) } else { toggled.insert(g.id) }
                } label: {
                    GroupHeading(group: g, collapsed: collapsed)
                }
                .buttonStyle(.plain)
            }
            .listSectionSeparator(.hidden)
        }
    }
}

struct GroupHeading: View {
    let group: TaskGroup
    var collapsed = false

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Image(systemName: "chevron.right")
                .font(.caption2.weight(.semibold))
                .rotationEffect(.degrees(collapsed ? 0 : 90))
                .foregroundStyle(DR.ink3)
            Text(group.label)
                .font(.drHeading)
                .foregroundStyle(group.tone == .danger ? DR.danger : group.tone == .exam ? DR.exam : DR.ink)
            if let sub = group.sub { Text("· " + sub).font(.drMeta).foregroundStyle(DR.ink3) }
            Text("\(group.items.count)").font(.drMeta).foregroundStyle(DR.ink3).monospacedDigit()
            Spacer()
        }
        .textCase(nil)
        .padding(.leading, 6)
        .padding(.vertical, 3)
        .contentShape(Rectangle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(group.label)\(group.sub.map { ", \($0)" } ?? ""), \(group.items.count) task\(group.items.count == 1 ? "" : "s")")
        .accessibilityValue(collapsed ? "Collapsed" : "Expanded")
        .accessibilityHint(collapsed ? "Shows these tasks" : "Hides these tasks")
        .accessibilityAddTraits(.isHeader)
    }
}

struct StatusLine: View {
    enum Tone { case ok, info, warn, error, off }
    var tone: Tone
    var text: String

    var body: some View {
        HStack(spacing: 6) {
            Circle().fill(color).frame(width: 7, height: 7)
            Text(text).font(.drMeta).foregroundStyle(tone == .error ? DR.danger : DR.ink2)
        }
    }

    private var color: Color {
        switch tone {
        case .ok: DR.leaf
        case .info: DR.accent
        case .warn: DR.warn
        case .error: DR.danger
        case .off: DR.lineStrong
        }
    }
}

/// Section heading for the side material ("Exams ahead", "Recent changes").
struct MarginHeading: View {
    let text: String
    var body: some View {
        Text(text).font(.drHeading).foregroundStyle(DR.ink).textCase(nil).padding(.top, 14)
    }
}

/// Loading, error and empty states shared by every page.
struct LoadState: View {
    var error: String?
    var loading: Bool
    var retry: () async -> Void

    var body: some View {
        if let error {
            VStack(alignment: .leading, spacing: 8) {
                Text(error).font(.drSmall).foregroundStyle(DR.danger)
                Button("Try again") { Task { await retry() } }
                    .buttonStyle(.borderless)
                    .font(.drSmall.weight(.semibold))
                    .foregroundStyle(DR.accentText)
            }
            .listRowSeparator(.hidden)
        } else if loading {
            ForEach(0..<5, id: \.self) { _ in
                RoundedRectangle(cornerRadius: 6).fill(DR.surface2).frame(height: 38).listRowSeparator(.hidden)
            }
        }
    }
}

struct ToastView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        if let t = model.toast {
            HStack(spacing: 14) {
                Text(t.text).font(.drSmall).foregroundStyle(DR.bg).lineLimit(2)
                if let undo = t.undo {
                    Button("Undo") {
                        model.toast = nil
                        Task { await undo() }
                    }
                    .font(.drSmall.weight(.semibold))
                    .foregroundStyle(DR.actionWash)
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
            .background(DR.ink, in: Capsule())
            .padding(.horizontal, 16)
            .padding(.bottom, 96)
            .transition(.move(edge: .bottom).combined(with: .opacity))
            .task(id: t.id) {
                AccessibilityNotification.Announcement(t.text).post()
                // VoiceOver users get longer to reach Undo.
                let seconds: Double = (t.undo == nil ? 2.5 : 5) * (UIAccessibility.isVoiceOverRunning ? 2.5 : 1)
                try? await Task.sleep(for: .seconds(seconds))
                if model.toast?.id == t.id { withAnimation { model.toast = nil } }
            }
            .id(t.id)
        }
    }
}

/// A plain list on the page background, light and dark (plain list rows default to system black).
struct PageList<Content: View>: View {
    @ViewBuilder var content: Content

    var body: some View {
        List {
            Group {
                OfflineRow()
                content
            }
            .listRowBackground(DR.bg)
        }
        .pageList()
    }
}

extension View {
    /// The page background and list look shared by every tab.
    func pageList() -> some View {
        self.listStyle(.plain)
            .listSectionSpacing(2)
            .environment(\.defaultMinListHeaderHeight, 0)
            .scrollContentBackground(.hidden)
            .background(DR.bg)
    }
}
