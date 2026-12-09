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

/// Find a U.S. college by name, abbreviation or city, from the federal IPEDS list.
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
    /// Owned here rather than by `.task(id:)`, which SwiftUI also cancels while the search field activates.
    @State private var pending: Task<Void, Never>?

    private var trimmed: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        List {
            if !trimmed.isEmpty {
                Section {
                    ForEach(results) { s in
                        Button { Task { await pick(s, nil) } } label: { SchoolRow(school: s, showsPlace: results.filter { $0.name == s.name }.count > 1) }
                            .disabled(saving)
                    }
                    if !searching, results.isEmpty, error == nil {
                        Text("No results").font(.drSmall).foregroundStyle(DR.ink2)
                    }
                    if let error { Text(error).font(.drSmall).foregroundStyle(DR.danger) }
                } footer: {
                    Button("Use “\(trimmed)”") { Task { await pick(nil, trimmed) } }
                        .font(.drSmall)
                        .disabled(saving)
                        .padding(.top, 6)
                }
            }
        }
        .overlay { if searching && results.isEmpty { ProgressView() } }
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search schools")
        .autocorrectionDisabled()
        .onChange(of: trimmed) { restart() }
        .onSubmit(of: .search) { restart() }
        .navigationTitle("Your school")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func restart() {
        pending?.cancel()
        pending = Task { await search() }
    }

    /// Searches for what is in the field when the request goes out, and again if the field changed
    /// meanwhile: the search field doesn't always report its last keystroke, so change events alone
    /// could leave "No results" under a name that has matches.
    private func search() async {
        try? await Task.sleep(for: .milliseconds(180))
        var q = trimmed
        while !Task.isCancelled {
            guard !q.isEmpty else { results = []; error = nil; searching = false; return }
            searching = true
            do {
                let r: SchoolList = try await model.api.get("/api/schools?q=\(queryValue(q))", cache: false)
                guard !Task.isCancelled else { return }
                if q == trimmed {
                    results = r.schools
                    error = nil
                    searching = false
                    return
                }
            } catch is CancellationError {
                return
            } catch {
                guard !Task.isCancelled else { return }
                if q == trimmed {
                    self.error = model.handle(error)
                    searching = false
                    return
                }
            }
            q = trimmed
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
    /// Only to tell apart schools with the same name.
    var showsPlace = false
    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(school.name).font(.drBody.weight(.medium)).foregroundStyle(DR.ink).multilineTextAlignment(.leading)
            if showsPlace {
                Text(school.place).font(.drMeta).foregroundStyle(DR.ink3)
            }
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
    }
}

/// School, current term, the school's terms to add, and the student's own terms. Used by Settings
/// and by setup. Everything is optional.
struct SchoolTermSections: View {
    /// Setup already titles the page "School and term", so it leaves the section unlabelled.
    var showsHeader = true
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
            if !model.terms.isEmpty {
                Picker("Current term", selection: Binding(get: { model.currentTermId ?? "" }, set: { id in Task { await save(["currentTermId": id.isEmpty ? nil : id]) } })) {
                    Text("None").tag("")
                    ForEach(model.terms) { t in Text(t.name).tag(t.id) }
                }
            }
        } header: {
            if showsHeader { Text("School and term") }
        }

        if !offeredPresets.isEmpty {
            Section {
                ForEach(offeredPresets) { p in
                    Button { Task { await addPreset(p) } } label: {
                        termRow(p.name, termSpan(p.startDate, p.endDate, clock: clock), trailing: "Add", busy: adding == p.id)
                    }
                    .disabled(adding != nil)
                }
            } header: {
                Text("School calendar")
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
                    // On the row, so the iOS 26 popover points at the term being deleted.
                    .confirmationDialog("Delete \(t.name)?", isPresented: Binding(get: { removing?.id == t.id }, set: { if !$0 { removing = nil } }), titleVisibility: .visible) {
                        Button("Delete term", role: .destructive) { Task { await delete(t) } }
                    } message: {
                        Text("Only the term’s dates are removed. Your tasks stay.")
                    }
            }
            Button { draft = TermDraft(clock: clock) } label: { Label("Add a term", systemImage: "plus") }
                .sheet(item: $draft) { d in TermSheet(draft: d).environment(model) }
        } header: {
            if !model.terms.isEmpty { Text("Your terms") }
        }
    }

    private func termRow(_ name: String, _ span: String, trailing: String?, busy: Bool = false) -> some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(name).font(.drBody).foregroundStyle(DR.ink)
                Text(span).font(.drMeta).foregroundStyle(DR.ink3).monospacedDigit()
            }
            Spacer()
            if busy { ProgressView() } else if let trailing { Text(trailing).font(.drSmall.weight(.medium)).foregroundStyle(trailing == "Current" ? DR.ink3 : DR.accentText) }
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
                Section {
                    TextField("Name", text: $draft.name)
                    DatePicker("Starts", selection: $draft.start, displayedComponents: .date)
                    DatePicker("Ends", selection: $draft.end, in: draft.start..., displayedComponents: .date)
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
