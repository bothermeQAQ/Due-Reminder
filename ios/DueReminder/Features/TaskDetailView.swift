import SwiftUI

private let fieldLabels = ["due_at": "Due", "late_due_at": "Late deadline", "start_at": "Start", "lifecycle": "Status at source", "status": "Done", "title": "Title", "submission_status": "Submission", "course_id": "Course", "type": "Type"]
private let reminderChoices = [(10080, "1 week"), (4320, "3 days"), (1440, "1 day"), (720, "12 h"), (180, "3 h"), (60, "1 h"), (15, "15 min")]
private let taskTypes = ["assignment", "homework", "quiz", "exam", "midterm", "final", "project", "presentation", "paper", "reading", "lab", "discussion", "other"]

/// The task inspector (src/components/tasks/TaskInspector.tsx) as a sheet.
struct TaskDetailView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    let taskId: String
    @State private var detail: TaskDetail?
    @State private var error: String?
    @State private var tab = "details"
    @State private var title = ""
    @State private var editingDate = false
    @State private var confirmDelete = false
    @FocusState private var titleFocused: Bool
    /// The last title sent, so leaving the field and closing the sheet don't save it twice.
    @State private var savedTitle: String?

    var body: some View {
        NavigationStack {
            Group {
                if let d = detail {
                    PageList {
                        top(d)
                        WorkspacePicker(label: "Section", selection: $tab, choices: [
                            ("details", "Details"), ("sources", "Sources \(d.sources.count)"), ("history", "History")
                        ])
                        .listRowSeparator(.hidden)
                        switch tab {
                        case "sources": sources(d)
                        case "history": history(d)
                        default: details(d)
                        }
                    }
                } else if let error {
                    VStack(spacing: 10) {
                        Text(error).foregroundStyle(DR.danger)
                        Button("Try again") { Task { await load() } }
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else {
                    ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
            .background(DR.bg)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    menu
                        // On the menu button, so the iOS 26 popover points at it.
                        .confirmationDialog("Delete this task?", isPresented: $confirmDelete, titleVisibility: .visible) {
                            Button("Delete", role: .destructive) {
                                if let t = detail?.task { Task { if await model.delete(t) { dismiss() } } }
                            }
                        } message: {
                            Text("It won’t come back on the next sync.")
                        }
                }
                ToolbarItem(placement: .topBarLeading) { Button("Close") { dismiss() } }
            }
            .task(id: model.revision) { await load() }
        }
        .overlay(alignment: .bottom) { ToastView() }
        .presentationDragIndicator(.visible)
        // Swiping the sheet away while renaming still keeps the new title.
        .onDisappear { if let t = detail?.task, titleFocused || title != t.title { saveTitle(t) } }
    }

    // MARK: Header

    @ViewBuilder private func top(_ d: TaskDetail) -> some View {
        let t = d.task
        HStack(alignment: .top, spacing: 4) {
            let done = model.isDone(t)
            CheckCircle(done: done, exam: t.isExamLike, label: t.title) { Task { await model.setDone(t, !done) } }
                .padding(.leading, -12).padding(.top, -8)
            VStack(alignment: .leading, spacing: 4) {
                TextField("Title", text: $title, axis: .vertical)
                    .font(.custom("DMSans-Semibold", size: 22, relativeTo: .title2))
                    .foregroundStyle(DR.ink)
                    .submitLabel(.done)
                    .focused($titleFocused)
                    .accessibilityLabel("Title")
                    // A multi-line field types Return as a new line: treat it as Done.
                    .onChange(of: title) { _, new in
                        if new.contains("\n") { title = new.replacingOccurrences(of: "\n", with: ""); titleFocused = false }
                    }
                    .onChange(of: titleFocused) { _, focused in if !focused { saveTitle(t) } }
                Text((model.isDone(t) && !t.isComplete ? "Done" : statusText(t)) + (t.requirement == "optional" ? " · Optional" : "")).font(.drSmall).foregroundStyle(model.isDone(t) ? DR.leaf : t.isOverdue() ? DR.danger : DR.ink2)
            }
        }
        .listRowSeparator(.hidden)
        if !d.conflicts.isEmpty {
            ForEach(d.conflicts.filter { $0.status == "pending" }) { c in conflict(c, zone: t.timezone) }
        }
    }

    private func statusText(_ t: TaskItem) -> String {
        if t.lifecycle == "cancelled" { return "Cancelled" }
        if t.lifecycle == "removed_at_source" { return "Removed at the source" }
        if t.isSubmitted { return t.submissionStatus == "graded" ? "Graded" : "Submitted" }
        if t.status == "done" { return "Done" }
        if t.isOverdue() { return "Overdue" }
        return "Open"
    }

    private func saveTitle(_ t: TaskItem) {
        let new = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !new.isEmpty, new != t.title else { title = t.title; return }
        guard new != savedTitle else { return }
        savedTitle = new
        Task {
            _ = await model.update(t, ["title": new], message: "Title saved")
            if savedTitle == new { savedTitle = nil }
        }
    }

    private func conflict(_ c: ConflictItem, zone: String) -> some View {
        let clock = model.clock
        return VStack(alignment: .leading, spacing: 8) {
            Text("Sources disagree about the \(fieldLabels[c.field]?.lowercased() ?? c.field).").font(.drSmall.weight(.medium))
            Text("Now: \(value(c.field, c.currentValue, clock, allDay: c.currentAllDay == true, zone: zone)) · \(c.sourceType.map(SourceNames.name) ?? "Another source") says \(value(c.field, c.proposedValue, clock, allDay: c.proposedAllDay == true, zone: zone))")
                .font(.drSmall).foregroundStyle(DR.ink2)
            if let e = c.evidence { Text("“\(e)”").font(.drMeta).foregroundStyle(DR.ink3) }
            HStack {
                Button("Use the new value") { Task { await resolve(c, true) } }.buttonStyle(.drPrimary)
                Button("Keep current") { Task { await resolve(c, false) } }.buttonStyle(.drSecondary)
            }
        }
        .padding(12)
        .background(DR.warnSoft, in: RoundedRectangle(cornerRadius: 10))
        .listRowSeparator(.hidden)
    }

    private func resolve(_ c: ConflictItem, _ accept: Bool) async {
        do {
            let _: OK = try await model.api.post("/api/conflicts/\(c.id)", ["accept": accept])
            await model.changed()
        } catch {
            model.show(model.handle(error))
            if (error as? APIError)?.status == 409 { await load() }
        }
    }

    // MARK: Details

    @ViewBuilder private func details(_ d: TaskDetail) -> some View {
        let t = d.task
        let clock = model.clock
        Section {
            row(t.isScheduled ? "Date" : "Due") {
                Button {
                    editingDate.toggle()
                } label: {
                    Text(t.eventTime.map { clock.full(t.eventDate(in: clock) ?? $0, allDay: t.allDay) } ?? (t.dateText ?? "No date"))
                        .foregroundStyle(t.isOverdue() ? DR.danger : DR.ink)
                        .monospacedDigit()
                }
                .buttonStyle(.plain)
            }
            if editingDate { DateEditor(task: t) { editingDate = false } }
            if let late = t.lateDate(in: clock) { row("Late until") { Text(clock.full(late, allDay: t.lateAllDay == true)).monospacedDigit() } }
            // Only a time the source gave: not a week's start, nor midnight on a date-only exam.
            if t.isScheduled, t.eventTime != nil, !t.allDay, let s = ISO.date(t.startAt) {
                row("Time") { Text("\(clock.full(s))\(ISO.date(t.endAt).map { " – \(clock.time($0))" } ?? "")").monospacedDigit() }
            }
            if t.dateStatus != "confirmed" && t.dateStatus != "week_only" {
                row("Date") { Text(dateStatusLabel(t.dateStatus)).foregroundStyle(DR.ink2) }
            }
            row("Type") {
                Menu {
                    ForEach(taskTypes, id: \.self) { k in
                        Button(k.capitalized) { Task { await model.update(t, ["type": k]) } }
                    }
                } label: {
                    HStack(spacing: 4) { Text(t.type.capitalized); Image(systemName: "chevron.up.chevron.down").font(.caption2) }
                }
                .tint(DR.ink)
            }
            if let c = t.course {
                row("Course") {
                    VStack(alignment: .trailing, spacing: 2) {
                        HStack(spacing: 5) { CourseDot(color: c.color, size: 7); Text(c.code) }
                        if let name = c.name { Text(name).font(.drMeta).foregroundStyle(DR.ink3).lineLimit(1) }
                    }
                }
            }
            if t.submissionStatus != "unknown" {
                row("Submission") { Text(t.submissionStatus.replacingOccurrences(of: "_", with: " ").capitalized) }
            }
            row("Reminders") {
                if t.eventTime != nil { reminderMenu(t) }
                else { Text("Needs a date").foregroundStyle(DR.ink2) }
            }
            if let s = t.url, let url = URL(string: s), url.scheme?.hasPrefix("http") == true {
                row("Link") { Button("Open") { openURL(url) } }
            }
        }
        .listSectionSeparator(.hidden)
        if let desc = t.description, !desc.isEmpty {
            Section {
                Text(desc).font(.drSmall).foregroundStyle(DR.ink2).listRowSeparator(.hidden)
            } header: { MarginHeading(text: "Notes") }
        }
    }

    private func dateStatusLabel(_ s: String) -> String {
        ["time_assumed": "Time not stated", "derived": "Derived — check", "week_only": "Week only", "tbd": "Not announced yet"][s] ?? s
    }

    private func reminderMenu(_ t: TaskItem) -> some View {
        let current = t.reminderOffsets
        let defaults = model.courses.first { $0.id == t.course?.id }?.reminderOffsets ?? model.settings?.reminderOffsets ?? []
        let shown = current ?? defaults
        return Menu {
            Button("Use my defaults") { Task { await model.update(t, ["reminderOffsets": nil], message: "Reminders reset") } }
            Button("No reminders") { Task { await model.update(t, ["reminderOffsets": [Int]()], message: "Reminders off") } }
            Divider()
            ForEach(reminderChoices, id: \.0) { m, label in
                Button {
                    var next = Set(shown)
                    if next.contains(m) { next.remove(m) } else { next.insert(m) }
                    Task { await model.update(t, ["reminderOffsets": Array(next).sorted(by: >)]) }
                } label: {
                    if shown.contains(m) { Label("\(label) before", systemImage: "checkmark") } else { Text("\(label) before") }
                }
            }
        } label: {
            Text(shown.isEmpty ? "Off" : shown.sorted(by: >).map { m in reminderChoices.first { $0.0 == m }?.1 ?? Relative.offset(m) }.joined(separator: ", ") + (current == nil ? " (default)" : ""))
                .lineLimit(2)
        }
        .tint(DR.ink)
    }

    private func row(_ label: String, @ViewBuilder _ value: () -> some View) -> some View {
        HStack(alignment: .firstTextBaseline) {
            Text(label).foregroundStyle(DR.ink3)
            Spacer(minLength: 16)
            value().multilineTextAlignment(.trailing)
        }
        .font(.drSmall)
        .listRowSeparatorTint(DR.line)
    }

    // MARK: Sources

    @ViewBuilder private func sources(_ d: TaskDetail) -> some View {
        let clock = model.clock
        ForEach(d.sources) { s in
            let fetched = s.sourceType == "web" || s.sourceType == "github" || (s.sourceType == "schedule_table" && s.sourceUrl != nil)
            // The student's own edit needs no label, quote or confidence: it is theirs.
            let mine = s.sourceType == "manual"
            let scheduled = d.task.isScheduled
            let statedLabel = ["web": "Page edited", "github": "File edited", "schedule_table": "Sheet edited", "class_post": "Posted", "gmail": "Sent", "email_file": "Sent", "email_text": "Sent"][s.sourceType]
            VStack(alignment: .leading, spacing: 5) {
                HStack(spacing: 6) {
                    Text(mine ? "You" : SourceNames.name(s.sourceType)).font(.drSmall.weight(.medium))
                    if s.ownsDueDate { Text("sets the deadline").font(.drMeta).foregroundStyle(DR.accentText) }
                    if let r = ISO.date(s.removedAt) { Text("removed \(clock.format(r, "EEE MMM d"))").font(.drMeta).foregroundStyle(DR.danger) }
                    Spacer()
                    Text("\(mine ? "edited" : fetched ? "checked" : "seen") \(Relative.ago(s.lastSeenAt))").font(.drMeta).foregroundStyle(DR.ink3)
                }
                if let label = s.sourceLabel, !mine { Text(label).font(.drMeta).foregroundStyle(DR.ink3).lineLimit(1) }
                if let due = ISO.date(s.observedDueAt) {
                    Text("\(mine ? (scheduled ? "" : "Due ") : scheduled ? "Says " : "Says due ")\(clock.deadline(due, allDay: s.observedAllDay == true, zone: d.task.timezone))\(ISO.date(s.observedLateDueAt).map { " · late until \(clock.deadline($0, allDay: s.observedLateAllDay == true, zone: d.task.timezone))" } ?? "")")
                        .font(.drSmall).foregroundStyle(DR.ink2).monospacedDigit()
                }
                if let e = s.evidence, !mine {
                    Text(e).font(.drSmall).foregroundStyle(DR.ink2)
                        .padding(.leading, 10)
                        .overlay(alignment: .leading) { Rectangle().fill(DR.lineStrong.opacity(0.6)).frame(width: 2) }
                }
                let page = s.evidenceLocation?["page"]?.number.map { "Page \(Int($0))" }
                let subject = s.evidenceLocation?["subject"]?.string.map { "Email “\($0)”" }
                let stated = statedLabel.flatMap { l in ISO.date(s.evidenceAt).map { "\(l) \(clock.full($0, allDay: s.sourceType == "class_post"))" } }
                let noEdit = fetched && s.evidenceAt == nil ? "Edit date not published" : nil
                if !mine {
                    Text([page, subject, stated, noEdit, "\(Int((s.confidence * 100).rounded()))% sure"].compactMap { $0 }.joined(separator: " · "))
                        .font(.drMeta).foregroundStyle(DR.ink3)
                }
                if let u = s.sourceUrl, let url = URL(string: u), url.scheme?.hasPrefix("http") == true {
                    Button("Open source") { openURL(url) }.font(.drMeta.weight(.medium)).buttonStyle(.borderless)
                }
            }
            .padding(.vertical, 4)
            .opacity(s.removedAt == nil ? 1 : 0.7)
            .listRowSeparatorTint(DR.line)
        }
    }

    // MARK: History

    @ViewBuilder private func history(_ d: TaskDetail) -> some View {
        let clock = model.clock
        if d.changes.isEmpty {
            Text("No changes").font(.drSmall).foregroundStyle(DR.ink3).listRowSeparator(.hidden)
        }
        ForEach(d.changes) { c in
            VStack(alignment: .leading, spacing: 3) {
                (Text(fieldLabels[c.field] ?? c.field).fontWeight(.medium) + Text("  \(value(c.field, c.oldValue, clock, allDay: c.oldAllDay == true, zone: d.task.timezone)) → \(value(c.field, c.newValue, clock, allDay: c.newAllDay == true, zone: d.task.timezone))").foregroundStyle(DR.ink2))
                    .font(.drSmall)
                Text("\(c.kind == "user" ? "You" : c.sourceType.map(SourceNames.name) ?? c.kind) · \(ISO.date(c.changedAt).map { clock.full($0) } ?? "")")
                    .font(.drMeta).foregroundStyle(DR.ink3)
                if let e = c.evidence, c.kind != "user" { Text("“\(e)”").font(.drMeta).foregroundStyle(DR.ink3) }
            }
            .listRowSeparatorTint(DR.line)
        }
    }

    /// allDay: a deadline that is a date with no time, named by its day in `zone` (the task's).
    private func value(_ field: String, _ v: String?, _ clock: Clock, allDay: Bool = false, zone: String? = nil) -> String {
        guard let v else { return field.hasSuffix("_at") ? "no date" : "none" }
        if let d = ISO.date(v) { return clock.deadline(d, allDay: allDay, zone: zone) }
        return v.replacingOccurrences(of: "_", with: " ")
    }

    // MARK: Menu and loading

    private var menu: some View {
        Menu {
            if let t = detail?.task {
                let done = model.isDone(t)
                Button { Task { await model.setDone(t, !done) } } label: {
                    Label(done ? "Mark not done" : "Mark done", systemImage: done ? "arrow.uturn.backward" : "checkmark.circle")
                }
                if t.lifecycle == "active" {
                    Button { Task { await bulk(t, "cancel", "Marked cancelled") } } label: {
                        Label("Mark cancelled", systemImage: "xmark.circle")
                    }
                } else if t.lifecycle == "cancelled" {
                    Button { Task { await bulk(t, "activate", "No longer cancelled") } } label: {
                        Label("Not cancelled", systemImage: "arrow.uturn.backward.circle")
                    }
                }
                if t.isActive && !done {
                    Button {
                        var visible = t
                        let edited = title.trimmingCharacters(in: .whitespacesAndNewlines)
                        if !edited.isEmpty { visible.title = edited }
                        Task { [visible] in await model.copyForAI(.task(visible.id), from: [visible]) }
                    } label: {
                        Label("Copy for AI", systemImage: "doc.on.doc")
                    }
                }
                Divider()
                Button(role: .destructive) { confirmDelete = true } label: { Label("Delete", systemImage: "trash") }
            }
        } label: {
            Image(systemName: "ellipsis.circle")
        }
        .accessibilityLabel("Task actions")
    }

    private func bulk(_ t: TaskItem, _ action: String, _ message: String) async {
        do {
            let _: OK = try await model.api.post("/api/tasks/bulk", ["ids": [t.id], "action": action])
            model.show(message)
            await model.changed()
        } catch { model.show(model.handle(error)) }
    }

    private func load() async {
        let session = model.api.sessionVersion
        do {
            let d: TaskDetail = try await model.api.get("/api/tasks/\(taskId)")
            guard !Task.isCancelled, session == model.api.sessionVersion, d.task.id == taskId else { return }
            detail = d
            if !titleFocused { title = d.task.title }
            error = nil
        } catch is CancellationError {
        } catch {
            guard !Task.isCancelled, session == model.api.sessionVersion else { return }
            if let status = (error as? APIError)?.status, [401, 403, 404].contains(status) {
                detail = nil
                title = ""
            }
            self.error = model.handle(error)
        }
    }
}

/// Date and time editing for one task.
struct DateEditor: View {
    @Environment(AppModel.self) private var model
    let task: TaskItem
    var done: () -> Void
    @State private var date = Date()
    @State private var hasTime = true
    @State private var saving = false

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            DatePicker(task.isScheduled ? "Date" : "Due", selection: $date, displayedComponents: hasTime ? [.date, .hourAndMinute] : [.date])
                .datePickerStyle(.graphical)
                .environment(\.timeZone, model.clock.tz)
            Toggle("Has a time", isOn: $hasTime).font(.drSmall)
            HStack {
                Button("Save") { Task { await save() } }.buttonStyle(.drPrimary)
                Button("Remove date") {
                    Task { await commit(["dueAt": nil, "startAt": nil, "endAt": nil, "allDay": false], message: "Date removed") }
                }
                .buttonStyle(.drSecondary)
                Spacer()
                Button("Cancel", action: done).buttonStyle(.drQuiet)
            }
        }
        .disabled(saving)
        .listRowSeparator(.hidden)
        .onAppear {
            date = task.eventDate(in: model.clock) ?? task.windowRange(in: model.clock)?.lowerBound ?? model.clock.cal.date(bySettingHour: 23, minute: 59, second: 0, of: Date()) ?? Date()
            hasTime = !task.allDay
        }
    }

    private func save() async {
        let clock = model.clock
        let value: Date
        if hasTime {
            value = date
        } else {
            // The picker displays the selected day in the account zone. Store that day in the course zone:
            // an exam with no time starts the day, a deadline ends it.
            let courseClock = TimeZone(identifier: task.timezone).map { Clock($0) } ?? clock
            var day = clock.cal.dateComponents([.year, .month, .day], from: date)
            day.hour = task.isExamLike ? 0 : 23
            day.minute = task.isExamLike ? 0 : 59
            guard let stored = courseClock.cal.date(from: day) else { return }
            value = stored
        }
        let iso = ISO.string(value)
        // An exam's or event's date is its start time (the web inspector moves both).
        let patch: [String: Any?] = task.isScheduled ? ["startAt": iso, "dueAt": iso, "allDay": !hasTime] : ["dueAt": iso, "allDay": !hasTime]
        await commit(patch, message: task.isExamLike ? "Exam time changed" : task.isEvent ? "Time changed" : "Due \(clock.deadline(value, allDay: !hasTime, zone: task.timezone))")
    }

    private func commit(_ patch: [String: Any?], message: String) async {
        guard !saving else { return }
        saving = true
        defer { saving = false }
        if await model.update(task, patch, message: message) { done() }
    }
}
