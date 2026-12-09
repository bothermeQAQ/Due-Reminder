import SwiftUI

/// Loads `/api/tasks?…` for a page and reloads after any change.
@MainActor
@Observable
final class TaskListLoader {
    var tasks: [TaskItem]?
    var error: String?

    func load(_ model: AppModel, _ query: String) async {
        if model.me == nil { try? await model.loadShared() }
        do {
            tasks = try await model.api.get("/api/tasks?\(query)")
            error = nil
        } catch is CancellationError {
        } catch {
            // Keep what's on screen; say the refresh failed.
            if tasks == nil { self.error = model.handle(error) } else { model.show(model.handle(error)) }
        }
    }
}

struct UpcomingView: View {
    @Environment(AppModel.self) private var model
    @State private var loader = TaskListLoader()
    @State private var kind = "all"
    @State private var course = "all"
    @State private var adding = false

    var body: some View {
        NavigationStack {
            PageList {
                WorkspaceTitle(title: "Upcoming")
                filters
                if let tasks = loader.tasks {
                    let groups = groups(tasks)
                    if groups.isEmpty {
                        Text("Nothing coming up").font(.drBody).foregroundStyle(DR.ink2).padding(.vertical, 24).listRowSeparator(.hidden)
                    } else {
                        TaskSections(groups: groups, mode: .day)
                    }
                } else {
                    LoadState(error: loader.error, loading: true) { await reload() }
                }
            }
            .workspaceNavigation("Upcoming") { adding = true }
            .refreshable { await reload() }
            .task(id: model.revision) { await reload() }
            .sheet(isPresented: $adding) { QuickAddSheet().environment(model) }
        }
    }

    private var filters: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                if let term = model.term { Text(term.name).font(.drSmall).foregroundStyle(DR.ink2) }
                Spacer()
                CourseMenu(selection: $course)
            }
            WorkspacePicker(label: "Show", selection: $kind, choices: [("all", "All"), ("work", "Assignments"), ("exams", "Exams")])
        }
        .listRowSeparator(.hidden)
    }

    private func groups(_ tasks: [TaskItem]) -> [TaskGroup] {
        let clock = model.clock
        let now = Date()
        let list = tasks.filter { t in
            if t.course?.archived == true { return false }
            if course != "all", (t.course?.id ?? "none") != course { return false }
            if kind == "exams", !t.isExamLike { return false }
            if kind == "work", t.isExamLike { return false }
            return Grouping.shownFromToday(t, clock: clock, now: now)
        }
        return Grouping.byWeek(list, clock: clock, weeks: TermWeeks(model.term, clock: clock), now: now)
    }

    private func reload() async { await loader.load(model, "status=open&sort=due_asc") }
}

struct CourseMenu: View {
    @Environment(AppModel.self) private var model
    @Binding var selection: String

    var body: some View {
        Menu {
            Picker("Course", selection: $selection) {
                Text("All courses").tag("all")
                ForEach(model.activeCourses) { c in Text(c.code).tag(c.id) }
                Text("No course").tag("none")
            }
        } label: {
            HStack(spacing: 4) {
                Text(selection == "all" ? "All courses" : selection == "none" ? "No course" : model.courses.first { $0.id == selection }?.code ?? "Course")
                Image(systemName: "chevron.down").font(.caption2.weight(.semibold))
            }
            .font(.drSmall.weight(.medium))
            .padding(.horizontal, 10)
            .frame(minHeight: 32)
            .background(DR.button, in: RoundedRectangle(cornerRadius: 8))
            .foregroundStyle(DR.ink)
        }
    }
}

struct TasksView: View {
    @Binding var searching: Bool
    @Environment(AppModel.self) private var model
    @State private var loader = TaskListLoader()
    @State private var status = "open"
    @State private var grouping = "week"
    @State private var query = ""
    @State private var adding = false

    private let statuses = [("open", "Open"), ("overdue", "Overdue"), ("done", "Done"), ("needs_date", "No date"), ("cancelled", "Cancelled"), ("all", "Everything")]

    var body: some View {
        NavigationStack {
            PageList {
                WorkspaceTitle(title: "Tasks")
                VStack(alignment: .leading, spacing: 10) {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 6) {
                            ForEach(statuses, id: \.0) { s in
                                Button(s.1) { status = s.0 }
                                    .font(.drSmall.weight(.medium))
                                    .padding(.horizontal, 12)
                                    .frame(minHeight: 32)
                                    .background(status == s.0 ? DR.actionWash : DR.button, in: Capsule())
                                    .foregroundStyle(status == s.0 ? DR.actionInk : DR.ink2)
                                    .frame(minHeight: 44)
                                    .buttonStyle(.plain)
                                    .accessibilityAddTraits(status == s.0 ? .isSelected : [])
                            }
                        }
                    }
                    WorkspacePicker(label: "Group by", selection: $grouping, choices: [("week", "By week"), ("course", "By course"), ("none", "No groups")])
                }
                .listRowSeparator(.hidden)

                if let tasks = loader.tasks {
                    let groups = groups(filtered(tasks))
                    if groups.allSatisfy({ $0.items.isEmpty }) {
                        Text(query.isEmpty ? "No tasks" : "No results").font(.drBody).foregroundStyle(DR.ink2).padding(.vertical, 24).listRowSeparator(.hidden)
                    } else {
                        TaskSections(groups: groups, mode: .day)
                    }
                } else {
                    LoadState(error: loader.error, loading: true) { await reload() }
                }
            }
            .searchable(text: $query, isPresented: $searching, prompt: "Search")
            .workspaceNavigation("Tasks", showsSearch: false) { adding = true }
            .refreshable { await reload() }
            .task(id: "\(model.revision)-\(status)") { await reload() }
            .sheet(isPresented: $adding) { QuickAddSheet().environment(model) }
        }
    }

    private func filtered(_ tasks: [TaskItem]) -> [TaskItem] {
        let q = query.trimmingCharacters(in: .whitespaces).lowercased()
        guard !q.isEmpty else { return tasks }
        return tasks.filter { $0.title.lowercased().contains(q) || ($0.course?.code.lowercased().contains(q) ?? false) || ($0.course?.name?.lowercased().contains(q) ?? false) }
    }

    private func groups(_ list: [TaskItem]) -> [TaskGroup] {
        let clock = model.clock
        switch grouping {
        case "course": return Grouping.byCourse(list)
        case "none": return [TaskGroup(id: "all", label: status == "done" ? "Completed" : "Tasks", items: list)]
        default:
            if status == "done" {
                // Completion history, by the day it was completed.
                let byDay = Dictionary(grouping: list) { t in ISO.date(t.completedAt ?? t.dueAt).map(clock.dayKey) ?? "unknown" }
                return byDay.keys.sorted(by: >).map { k in
                    let d = clock.day(k)
                    return TaskGroup(id: k, label: d.map { TaskItem.dayName($0, clock: clock, now: Date()) } ?? "Earlier", items: byDay[k] ?? [])
                }
            }
            guard status == "open" else { return Grouping.byWeek(list, clock: clock, weeks: TermWeeks(model.term, clock: clock)) }
            // As on Today: open items long past start folded at the end, so the list starts near this week.
            let now = Date()
            let past = list.filter { $0.isStalePast(now) }
            let weeks = Grouping.byWeek(list.filter { !$0.isStalePast(now) }, clock: clock, weeks: TermWeeks(model.term, clock: clock), now: now)
            return weeks + (past.isEmpty ? [] : [TaskGroup(id: "past", label: "Past, status unknown", sub: "older than 2 weeks", items: past, collapsed: true)])
        }
    }

    private func reload() async { await loader.load(model, "status=\(status)&sort=\(status == "done" ? "due_desc" : "due_asc")") }
}

/// One course's tasks (the web's /courses/[id]).
struct CourseTasksView: View {
    @Environment(AppModel.self) private var model
    let course: Course
    @State private var loader = TaskListLoader()
    @State private var adding = false
    @State private var editing = false

    var body: some View {
        PageList {
            if let name = course.name { Text(name).font(.drSmall).foregroundStyle(DR.ink2).listRowSeparator(.hidden) }
            if let tasks = loader.tasks {
                let clock = model.clock
                let open = tasks.filter(\.isOpen)
                let done = tasks.filter { !$0.isOpen }
                TaskSections(groups: Grouping.byWeek(open, clock: clock, weeks: TermWeeks(model.term, clock: clock)) + (done.isEmpty ? [] : [TaskGroup(id: "closed", label: "Done or closed", items: done, collapsed: true)]), mode: .day)
            } else {
                LoadState(error: loader.error, loading: true) { await reload() }
            }
        }
        .navigationTitle(course.code)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button { adding = true } label: { Image(systemName: "plus") }.accessibilityLabel("Add a task to \(course.code)")
            }
            ToolbarItem(placement: .secondaryAction) {
                Button { editing = true } label: { Label("Course settings", systemImage: "slider.horizontal.3") }
            }
        }
        .sheet(isPresented: $adding) { QuickAddSheet(defaultCourseId: course.id).environment(model) }
        .sheet(isPresented: $editing) { CourseEditSheet(course: model.courses.first { $0.id == course.id } ?? course).environment(model) }
        .refreshable { await reload() }
        .task(id: model.revision) { await reload() }
    }

    private func reload() async { await loader.load(model, "status=all&course=\(course.id)&sort=due_asc") }
}
