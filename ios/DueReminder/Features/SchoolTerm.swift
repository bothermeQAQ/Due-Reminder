import SwiftUI

/// "Sep 21 – Dec 11, 2026", or with both years when a term spans New Year.
func termSpan(_ start: String, _ end: String, clock: Clock) -> String {
    guard let a = clock.day(start), let b = clock.day(end) else { return "\(start) – \(end)" }
    let sameYear = clock.cal.component(.year, from: a) == clock.cal.component(.year, from: b)
    return "\(clock.format(a, sameYear ? "MMM d" : "MMM d, yyyy")) – \(clock.format(b, "MMM d, yyyy"))"
}

func queryValue(_ s: String) -> String {
    var allowed = CharacterSet.urlQueryAllowed
    allowed.remove(charactersIn: "&+=?#")
    return s.addingPercentEncoding(withAllowedCharacters: allowed) ?? ""
}

/// Find a U.S. college by name, abbreviation ("UCSD") or city, from the federal IPEDS list.
struct SchoolSearchView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    /// A school from the list, or a name typed by hand for one that isn't listed.
    let onPick: (School?, String?) async -> Void
    @State private var query = ""
    @State private var results: [School] = []
    @State private var searching = false
    @State private var error: String?
    @State private var saving = false

    private var trimmed: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        List {
            if trimmed.isEmpty {
                Section {
                    Text("Type your school’s name, an abbreviation like UCSD, or its city.")
                        .font(.drSmall).foregroundStyle(DR.ink2)
                } footer: {
                    Text("Colleges and universities in the United States, from the U.S. Department of Education.")
                }
            } else {
                Section {
                    ForEach(results) { s in
                        Button { Task { await pick(s, nil) } } label: { SchoolRow(school: s) }
                            .disabled(saving)
                    }
                    if !searching, results.isEmpty, error == nil {
                        Text("No U.S. college matches “\(trimmed)”.").font(.drSmall).foregroundStyle(DR.ink2)
                    }
                    if let error { Text(error).font(.drSmall).foregroundStyle(DR.danger) }
                } footer: {
                    Button("My school isn’t listed. Use “\(trimmed)”.") { Task { await pick(nil, trimmed) } }
                        .font(.drSmall)
                        .disabled(saving)
                        .padding(.top, 6)
                }
            }
        }
        .overlay { if searching && results.isEmpty { ProgressView() } }
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "School name or abbreviation")
        .autocorrectionDisabled()
        .task(id: trimmed) { await search() }
        .navigationTitle("Your school")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func search() async {
        let q = trimmed
        guard !q.isEmpty else { results = []; error = nil; return }
        try? await Task.sleep(for: .milliseconds(180))
        guard !Task.isCancelled else { return }
        searching = true
        defer { searching = false }
        do {
            let r: SchoolList = try await model.api.get("/api/schools?q=\(queryValue(q))", cache: false)
            guard q == trimmed else { return }
            results = r.schools
            error = nil
        } catch is CancellationError {
        } catch {
            self.error = model.handle(error)
        }
    }

    private func pick(_ school: School?, _ typed: String?) async {
        saving = true
        defer { saving = false }
        await onPick(school, typed)
        dismiss()
    }
}

struct SchoolRow: View {
    let school: School
    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(school.name).font(.drBody.weight(.medium)).foregroundStyle(DR.ink).multilineTextAlignment(.leading)
            Text([school.place, school.calendarLabel].compactMap { $0 }.joined(separator: " · "))
                .font(.drMeta).foregroundStyle(DR.ink3)
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
    }
}

/// School, current term, the school's terms to add, and the student's own terms. Used by Settings
/// and by setup. Everything is optional.
struct SchoolTermSections: View {
    @Environment(AppModel.self) private var model
    @State private var draft: TermDraft?
    @State private var adding: String?
    @State private var removing: Term?

    private var clock: Clock { model.clock }
    private var schoolName: String? { model.school?.name ?? model.settings?.school }

    /// Published dates for the saved school that aren't added yet.
    private var offeredPresets: [TermPreset] {
        let source = model.schoolPresets.isEmpty ? namedPresets : model.schoolPresets
        return source.filter { p in !model.terms.contains { $0.name == p.name && $0.startDate == p.startDate } }
    }

    /// A school typed by hand still gets its published calendar when we have one.
    private var namedPresets: [TermPreset] {
        let key = schoolKey(model.settings?.school ?? "")
        guard !key.isEmpty else { return [] }
        return model.presets.filter { $0.schools.contains { schoolKey($0) == key } }
    }

    private var offeredTypical: [TermTemplate] {
        model.typicalTerms.filter { t in !model.terms.contains { $0.name == t.name } }
    }

    var body: some View {
        Section {
            NavigationLink {
                SchoolSearchView { school, typed in await saveSchool(school, typed) }
            } label: {
                LabeledContent("School") {
                    Text(schoolName ?? "Choose").foregroundStyle(schoolName == nil ? DR.accentText : DR.ink2).lineLimit(2)
                }
            }
            if let label = model.school?.calendarLabel {
                LabeledContent("Calendar", value: label)
            }
            if !model.terms.isEmpty {
                Picker("Current term", selection: Binding(get: { model.currentTermId ?? "" }, set: { id in Task { await save(["currentTermId": id.isEmpty ? nil : id]) } })) {
                    Text("None").tag("")
                    ForEach(model.terms) { t in Text(t.name).tag(t.id) }
                }
            }
        } header: {
            Text("School and term")
        } footer: {
            Text("With term dates, “Week 5” and “finals week” in a syllabus become real dates, and Upcoming and Calendar show week numbers.")
        }

        if !offeredPresets.isEmpty {
            Section {
                ForEach(offeredPresets) { p in
                    Button { Task { await addPreset(p) } } label: {
                        termRow(p.name, termSpan(p.startDate, p.endDate, clock: clock), trailing: adding == p.id ? nil : "Add")
                    }
                    .disabled(adding != nil)
                }
            } header: {
                Text("\(offeredPresets[0].school) terms")
            } footer: {
                Text("From \(offeredPresets[0].school)’s published academic calendar.")
            }
        } else if !offeredTypical.isEmpty {
            let kinds = Set(offeredTypical.map(\.calendar))
            Section {
                ForEach(offeredTypical) { t in
                    Button { draft = TermDraft(template: t, clock: clock) } label: {
                        termRow(kinds.count > 1 ? "\(t.name) (\(t.calendar))" : t.name, termSpan(t.startDate, t.endDate, clock: clock), trailing: "Review")
                    }
                }
            } header: {
                Text(kinds.count > 1 ? "Typical term dates" : "Typical \(offeredTypical[0].calendar) dates")
            } footer: {
                Text(kinds.count > 1
                     ? "Your school’s calendar varies, so here are typical semester and quarter dates. Tap one to check it against your school’s academic calendar, adjust it, and add it."
                     : "Typical dates for a \(offeredTypical[0].calendar) calendar, not your school’s official ones. Tap a term to check it against your school’s academic calendar, adjust it, and add it.")
            }
        }

        Section {
            ForEach(model.terms) { t in
                termRow(t.name, termSpan(t.startDate, t.endDate, clock: clock), trailing: t.id == model.currentTermId ? "Current" : nil)
                    .swipeActions {
                        Button(role: .destructive) { removing = t } label: { Label("Delete", systemImage: "trash") }
                    }
                    .contextMenu {
                        if t.id != model.currentTermId {
                            Button { Task { await save(["currentTermId": t.id]) } } label: { Label("Make current", systemImage: "checkmark.circle") }
                        }
                        Button(role: .destructive) { removing = t } label: { Label("Delete", systemImage: "trash") }
                    }
            }
            Button { draft = TermDraft(clock: clock) } label: { Label("Add a term", systemImage: "plus") }
                .sheet(item: $draft) { d in TermSheet(draft: d).environment(model) }
                .confirmationDialog(removing.map { "Delete \($0.name)?" } ?? "", isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }), titleVisibility: .visible, presenting: removing) { t in
                    Button("Delete term", role: .destructive) { Task { await delete(t) } }
                } message: { _ in
                    Text("Only the term’s dates are removed. Your tasks stay.")
                }
        } header: {
            if !model.terms.isEmpty { Text("Your terms") }
        }
    }

    private func termRow(_ name: String, _ span: String, trailing: String?) -> some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(name).font(.drBody).foregroundStyle(DR.ink)
                Text(span).font(.drMeta).foregroundStyle(DR.ink3).monospacedDigit()
            }
            Spacer()
            if let trailing { Text(trailing).font(.drSmall.weight(.medium)).foregroundStyle(trailing == "Current" ? DR.ink3 : DR.accentText) } else { ProgressView() }
        }
        .accessibilityElement(children: .combine)
    }

    private func save(_ patch: [String: Any?]) async {
        do { try await model.saveSettings(patch) } catch { model.show(model.handle(error)) }
    }

    private func saveSchool(_ school: School?, _ typed: String?) async {
        if let school { await save(["schoolId": school.id]) } else { await save(["school": typed]) }
    }

    private func addPreset(_ p: TermPreset) async {
        adding = p.id
        defer { adding = nil }
        do {
            let _: Term = try await model.api.post("/api/terms", ["presetId": p.id, "makeCurrent": true])
            model.show("\(p.name) added")
            await model.changed()
        } catch { model.show(model.handle(error)) }
    }

    private func delete(_ t: Term) async {
        removing = nil
        do {
            let _: OK = try await model.api.delete("/api/terms/\(t.id)")
            model.show("\(t.name) deleted")
            await model.changed()
        } catch { model.show(model.handle(error)) }
    }
}

/// A term being added: blank, or typical dates to adjust.
struct TermDraft: Identifiable {
    let id = UUID()
    var name = ""
    var start: Date
    var end: Date
    var week1: Date?
    var finalsStart: Date?
    var finalsEnd: Date?
    var typical = false

    init(clock: Clock) {
        start = clock.startOfDay(Date())
        end = clock.add(days: 77, to: start)
    }

    init(template t: TermTemplate, clock: Clock) {
        name = t.name
        start = clock.day(t.startDate) ?? Date()
        end = clock.day(t.endDate) ?? Date()
        week1 = clock.day(t.week1Start)
        finalsStart = clock.day(t.finalsStart)
        finalsEnd = clock.day(t.finalsEnd)
        typical = true
    }
}

/// Add a term with its own dates, or adjust typical ones before adding them.
struct TermSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var draft: TermDraft
    @State private var hasWeek1: Bool
    @State private var hasFinals: Bool
    @State private var busy = false
    @State private var error: String?

    init(draft: TermDraft) {
        _draft = State(initialValue: draft)
        _hasWeek1 = State(initialValue: draft.week1 != nil && draft.week1 != draft.start)
        _hasFinals = State(initialValue: draft.finalsStart != nil)
    }

    var body: some View {
        NavigationStack {
            Form {
                if draft.typical {
                    Section {
                        Text("These are typical dates. Check them against your school’s academic calendar and change any that differ.")
                            .font(.drSmall).foregroundStyle(DR.ink2)
                    }
                }
                Section {
                    TextField("Name, like Spring 2027", text: $draft.name)
                    DatePicker("Starts", selection: $draft.start, displayedComponents: .date)
                    DatePicker("Ends", selection: $draft.end, in: draft.start..., displayedComponents: .date)
                } footer: {
                    Text("The first and last day of the term, finals included.")
                }
                Section {
                    Toggle("Week 1 starts on another day", isOn: $hasWeek1)
                    if hasWeek1 {
                        DatePicker("Week 1 starts", selection: Binding(get: { draft.week1 ?? draft.start }, set: { draft.week1 = $0 }), displayedComponents: .date)
                    }
                    Toggle("Finals week", isOn: $hasFinals)
                    if hasFinals {
                        DatePicker("Finals start", selection: Binding(get: { draft.finalsStart ?? model.clock.add(days: -4, to: draft.end) }, set: { draft.finalsStart = $0 }), in: draft.start...draft.end, displayedComponents: .date)
                        DatePicker("Finals end", selection: Binding(get: { draft.finalsEnd ?? draft.end }, set: { draft.finalsEnd = $0 }), in: (draft.finalsStart ?? draft.start)...draft.end, displayedComponents: .date)
                    }
                } footer: {
                    Text("Week numbers count from week 1. Finals dates let “during finals week” in a syllabus become a real date.")
                }
                if let error { Text(error).foregroundStyle(DR.danger).font(.drSmall) }
            }
            .environment(\.timeZone, model.clock.tz)
            .navigationTitle(draft.typical ? draft.name : "Add a term")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if busy { ProgressView() } else {
                        Button("Add") { Task { await add() } }.disabled(draft.name.trimmingCharacters(in: .whitespaces).isEmpty)
                    }
                }
            }
        }
        .presentationDetents([.large])
    }

    private func add() async {
        busy = true
        defer { busy = false }
        let clock = model.clock
        let name = draft.name.trimmingCharacters(in: .whitespaces)
        do {
            let _: Term = try await model.api.post("/api/terms", [
                "name": name,
                "startDate": clock.dayKey(draft.start),
                "endDate": clock.dayKey(draft.end),
                // Week numbers count from week 1 (the term's first day unless the school says otherwise).
                "week1Start": clock.dayKey(hasWeek1 ? (draft.week1 ?? draft.start) : draft.start),
                "finalsStart": hasFinals ? clock.dayKey(draft.finalsStart ?? clock.add(days: -4, to: draft.end)) : nil,
                "finalsEnd": hasFinals ? clock.dayKey(draft.finalsEnd ?? draft.end) : nil,
                "timezone": clock.tz.identifier,
                "makeCurrent": true,
            ])
            model.show("\(name) added")
            await model.changed()
            dismiss()
        } catch { self.error = model.handle(error) }
    }
}
