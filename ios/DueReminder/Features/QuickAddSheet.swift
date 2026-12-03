import SwiftUI

/// Quick add (src/components/app/QuickAdd.tsx): type one line, see what was understood, add it.
struct QuickAddSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    var defaultCourseId: String?
    @State private var text = ""
    @State private var parsed: QuickAddResult?
    @State private var parsedFor = ""
    @State private var busy = false
    @State private var error: String?
    @FocusState private var focused: Bool

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 16) {
                // One line, so Return adds the task (as on the web).
                TextField("Homework 4 for CSE 100 due Friday 5pm", text: $text)
                    .textFieldStyle(.dr)
                    .focused($focused)
                    .submitLabel(.done)
                    .onSubmit { Task { await add() } }
                    .accessibilityLabel("Task, with its date and course")
                preview
                if let error { Text(error).font(.drSmall).foregroundStyle(DR.danger) }
                Text("Write the date and course in the line, like “Lab 3 DATA 101 Thu 11:59pm”. You can change anything later.")
                    .font(.drMeta).foregroundStyle(DR.ink3)
                Spacer()
            }
            .padding(20)
            .background(DR.bg)
            .navigationTitle("Add a task")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Add") { Task { await add() } }.disabled(text.trimmingCharacters(in: .whitespaces).count < 2 || busy)
                }
            }
            .task(id: text) { await parse() }
            .onAppear { focused = true }
        }
        .presentationDetents([.medium, .large])
    }

    @ViewBuilder private var preview: some View {
        if let p = current {
            let clock = model.clock
            let course = model.courses.first { $0.id == (p.courseId ?? (p.unknownCourseCode == nil ? defaultCourseId : nil)) }
            VStack(alignment: .leading, spacing: 8) {
                Text(p.title.isEmpty ? "Untitled" : p.title).font(.drBody.weight(.medium)).foregroundStyle(DR.ink)
                HStack(spacing: 8) {
                    chip(systemImage: "calendar", text: ISO.date(p.dueAt).map { clock.full($0, allDay: p.allDay) } ?? "No date", tint: p.dueAt == nil ? DR.ink3 : DR.accentText)
                    if let c = course {
                        chip(dot: c.color, text: c.code, tint: DR.ink2)
                    } else if let code = p.unknownCourseCode {
                        chip(systemImage: "plus", text: "New course \(code)", tint: DR.ink2)
                    }
                    if p.type != "assignment" && p.type != "other" { chip(systemImage: nil, text: p.type.capitalized, tint: DR.exam) }
                }
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(DR.surface2, in: RoundedRectangle(cornerRadius: 10))
            .accessibilityElement(children: .combine)
        }
    }

    private func chip(systemImage: String? = nil, dot: String? = nil, text: String, tint: Color) -> some View {
        HStack(spacing: 4) {
            if let systemImage { Image(systemName: systemImage).font(.caption2) }
            if let dot { CourseDot(color: dot, size: 7) }
            Text(text)
        }
        .font(.drMeta.weight(.medium))
        .foregroundStyle(tint)
        .padding(.horizontal, 8).padding(.vertical, 4)
        .background(DR.bg, in: Capsule())
    }

    private var current: QuickAddResult? {
        let q = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return q.count >= 2 && parsedFor == q ? parsed : nil
    }

    private func parse() async {
        let q = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard q.count >= 2 else { return }
        try? await Task.sleep(for: .milliseconds(160))
        guard !Task.isCancelled else { return }
        if let r: QuickAddResult = try? await model.api.post("/api/tasks/parse", ["text": q]) {
            parsed = r
            parsedFor = q
        }
    }

    /// The task the web's quick add would create from a parsed line.
    static func createBody(_ p: QuickAddResult, defaultCourseId: String?) -> [String: Any?] {
        var body: [String: Any?] = [
            "title": p.title,
            "type": p.type == "other" ? "assignment" : p.type,
            "courseId": p.courseId ?? (p.unknownCourseCode == nil ? defaultCourseId : nil),
            "dueAt": p.dueAt,
            "allDay": p.allDay,
            "dateStatus": p.dueAt == nil ? "tbd" : p.allDay ? "time_assumed" : "confirmed",
            "dateText": p.dateText,
        ]
        // Optional, not nullable: leave it out unless a new course code was typed.
        if let code = p.unknownCourseCode { body["newCourseCode"] = code }
        return body
    }

    private func add() async {
        let q = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard q.count >= 2, !busy else { return }
        busy = true
        defer { busy = false }
        do {
            let p: QuickAddResult
            if let c = current { p = c } else { p = try await model.api.post("/api/tasks/parse", ["text": q]) }
            let body = Self.createBody(p, defaultCourseId: defaultCourseId)
            let r: Created = try await model.api.post("/api/tasks", body)
            dismiss()
            model.show("Added “\(p.title)”") {
                await model.undo { let _: OK = try await model.api.post("/api/tasks/bulk", ["ids": [r.id], "action": "delete"]) }
            }
            await model.changed()
        } catch {
            self.error = model.handle(error)
        }
    }
}
