import SwiftUI

/// Course settings (the web's /courses/[id]): name, colour, reminders, mute, finished, and merging a
/// duplicate (like "COGS 9" and "COGS9") into another course.
struct CourseEditSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let course: Course

    @State private var name: String
    @State private var color: String
    @State private var muted: Bool
    @State private var finished: Bool
    @State private var reminderMode: String
    @State private var offsets: Set<Int>
    @State private var mergeInto: String = ""
    @State private var confirmMerge = false
    @State private var busy = false
    @State private var error: String?

    private let offsetChoices = [(10080, "1 week before"), (4320, "3 days before"), (1440, "1 day before"), (720, "12 hours before"), (180, "3 hours before"), (60, "1 hour before"), (15, "15 minutes before")]

    init(course: Course) {
        self.course = course
        _name = State(initialValue: course.name ?? "")
        _color = State(initialValue: course.color)
        _muted = State(initialValue: course.muted)
        _finished = State(initialValue: course.hidden || course.archived)
        _reminderMode = State(initialValue: course.reminderOffsets == nil ? "default" : (course.reminderOffsets?.isEmpty == true ? "none" : "custom"))
        _offsets = State(initialValue: Set(course.reminderOffsets ?? []))
    }

    private var others: [Course] { model.courses.filter { $0.id != course.id } }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    LabeledContent("Code", value: course.code)
                    TextField("Course name (optional)", text: $name)
                } footer: {
                    Text("Shown next to the code, like “COGS 108 · Data Science in Practice”.")
                }
                Section("Colour") {
                    HStack(spacing: 14) {
                        ForEach(DR.pigments, id: \.self) { p in
                            let hex = String(format: "#%06X", p)
                            let on = DR.isPigment(color, p)
                            Button { color = hex } label: {
                                Circle().fill(DR.course(hex)).frame(width: 30, height: 30)
                                    .overlay(Circle().strokeBorder(DR.ink, lineWidth: on ? 2.5 : 0).padding(-4))
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(DR.pigmentName(p))
                            .accessibilityAddTraits(on ? .isSelected : [])
                        }
                    }
                    .padding(.vertical, 6)
                }
                Section {
                    Picker("Reminders", selection: $reminderMode) {
                        Text("Same as my default").tag("default")
                        Text("Custom for this course").tag("custom")
                        Text("None").tag("none")
                    }
                    if reminderMode == "custom" {
                        ForEach(offsetChoices, id: \.0) { m, label in
                            Button {
                                if offsets.contains(m) { offsets.remove(m) } else { offsets.insert(m) }
                            } label: {
                                HStack {
                                    Text(label).foregroundStyle(DR.ink)
                                    Spacer()
                                    if offsets.contains(m) { Image(systemName: "checkmark").foregroundStyle(DR.accent) }
                                }
                            }
                        }
                    }
                } header: {
                    Text("Reminders for this course")
                }
                Section {
                    Toggle("Mute", isOn: $muted)
                    Toggle("Finished", isOn: $finished)
                } footer: {
                    Text("Muted courses keep their tasks but send no reminders or change alerts. Finished courses are hidden from Today, Upcoming and Calendar.")
                }
                if !others.isEmpty {
                    Section {
                        Picker("Merge into", selection: $mergeInto) {
                            Text("Choose a course").tag("")
                            ForEach(others) { c in Text(c.name.map { "\(c.code) · \($0)" } ?? c.code).tag(c.id) }
                        }
                        Button("Merge \(course.code) into it…", role: .destructive) { confirmMerge = true }
                            .disabled(mergeInto.isEmpty || busy)
                    } header: {
                        Text("Merge into another course")
                    } footer: {
                        Text("For duplicates of the same course. Its tasks move over and \(course.code) becomes another name for that course.")
                    }
                }
                if let error { Text(error).font(.drSmall).foregroundStyle(DR.danger) }
            }
            .navigationTitle(course.code)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(busy) }
                ToolbarItem(placement: .confirmationAction) {
                    if busy { ProgressView() } else { Button("Save") { Task { await save() } } }
                }
            }
            .confirmationDialog("Merge \(course.code) into \(others.first { $0.id == mergeInto }?.code ?? "")?", isPresented: $confirmMerge, titleVisibility: .visible) {
                Button("Merge", role: .destructive) { Task { await merge() } }
            } message: {
                Text("This can’t be undone.")
            }
        }
        .interactiveDismissDisabled(busy)
    }

    private func save() async {
        busy = true
        error = nil
        defer { busy = false }
        var patch: [String: Any?] = [
            "name": name.trimmingCharacters(in: .whitespaces).isEmpty ? nil : name.trimmingCharacters(in: .whitespaces),
            "color": color,
            "muted": muted,
            "hidden": finished,
        ]
        switch reminderMode {
        case "none": patch["reminderOffsets"] = [Int]()
        case "custom": patch["reminderOffsets"] = Array(offsets).sorted(by: >)
        default: patch["reminderOffsets"] = nil
        }
        do {
            let _: OK = try await model.api.patch("/api/courses/\(course.id)", patch)
            model.show("\(course.code) saved")
            await model.changed()
            dismiss()
        } catch { self.error = model.handle(error) }
    }

    private func merge() async {
        busy = true
        defer { busy = false }
        do {
            let _: OK = try await model.api.post("/api/courses/\(course.id)/merge", ["into": mergeInto])
            model.show("\(course.code) merged")
            await model.changed()
            dismiss()
        } catch { self.error = model.handle(error) }
    }
}
