import SwiftUI
import UserNotifications

struct SettingsView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.openURL) private var openURL
    @AppStorage("appearance") private var appearance = "system"
    @State private var localOn = Reminders.shared.enabled
    @State private var permission: UNAuthorizationStatus = .notDetermined
    @State private var pending = 0
    @State private var confirmSignOut = false
    @State private var confirmDelete = false
    @State private var deleting = false
    @State private var addingTerm = false
    @State private var school = ""

    private let offsetChoices = [(10080, "1 week before"), (4320, "3 days before"), (1440, "1 day before"), (720, "12 hours before"), (180, "3 hours before"), (60, "1 hour before"), (15, "15 minutes before")]
    private let intervals = [(15, "Every 15 minutes"), (30, "Every 30 minutes"), (60, "Every hour"), (180, "Every 3 hours"), (360, "Every 6 hours"), (0, "Only when I press Sync")]

    var body: some View {
        Form {
            account
            reminders
            if let s = model.settings {
                term(s)
                Section {
                    Toggle("Deadline changes", isOn: binding(s.changeAlerts, "changeAlerts"))
                    Toggle("Overdue tasks", isOn: binding(s.overdueAlerts, "overdueAlerts"))
                    Toggle("New tasks from sources", isOn: binding(s.newTaskAlerts, "newTaskAlerts"))
                } header: {
                    Text("Alerts in Notifications")
                } footer: {
                    Text("Shown in More › Notifications. Due-date reminders are set above.")
                }
                Section("Sync") {
                    Picker("Check sources", selection: Binding(get: { s.syncIntervalMinutes }, set: { v in Task { await save(["syncIntervalMinutes": v]) } })) {
                        ForEach(intervals, id: \.0) { Text($0.1).tag($0.0) }
                    }
                }
            }
            Section("Appearance") {
                Picker("Theme", selection: $appearance) {
                    Text("System").tag("system")
                    Text("Light").tag("light")
                    Text("Dark").tag("dark")
                }
                .pickerStyle(.segmented)
            }
            Section {
                Link("Privacy policy", destination: model.serverURL.appending(path: "privacy"))
                if model.me?.isDemo == false {
                    Link("Change password or export your data", destination: model.serverURL.appending(path: "settings"))
                }
                Button("Sign out") { confirmSignOut = true }
            }
            if model.me?.isDemo == false {
                Section {
                    Button("Delete account…", role: .destructive) { confirmDelete = true }
                        .disabled(deleting)
                } footer: {
                    Text("Deletes your account, tasks, imports and connections from the server. Connected Google access is revoked. This can’t be undone.")
                }
            }
        }
        .tint(DR.accent)
        .scrollContentBackground(.hidden)
        .background(DR.sidebar)
        .navigationTitle("Settings")
        .task { await refreshState(); school = model.settings?.school ?? "" }
        .sheet(isPresented: $addingTerm) { TermSheet().environment(model) }
        .confirmationDialog("Sign out of Due Reminder on this iPhone?", isPresented: $confirmSignOut, titleVisibility: .visible) {
            Button("Sign out", role: .destructive) { Task { await model.signOut() } }
        } message: {
            Text("Reminders scheduled on this iPhone are removed. Your tasks stay on the server.")
        }
        .alert("Delete your account?", isPresented: $confirmDelete) {
            Button("Delete account", role: .destructive) { Task { await deleteAccount() } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Your account, tasks, imports and source connections are deleted from the server for good. Export your data on the web first if you want a copy.")
        }
    }

    // MARK: Sections

    @ViewBuilder private var account: some View {
        if let me = model.me {
            Section {
                LabeledContent("Email", value: me.isDemo ? "Demo session" : me.email)
                LabeledContent("Time zone", value: me.timezone.replacingOccurrences(of: "_", with: " "))
                let device = TimeZone.current.identifier
                if device != me.timezone, !me.isDemo {
                    Button("Use this iPhone’s time zone (\(device.replacingOccurrences(of: "_", with: " ")))") {
                        Task { await save(["timezone": device]); model.show("Dates now show in \(device.replacingOccurrences(of: "_", with: " "))") }
                    }
                }
                LabeledContent("Server", value: model.api.serverLabel)
            } header: {
                Text("Account")
            } footer: {
                Text("Dates show in your account’s time zone on every device, so a deadline is the same day on the web and on this iPhone.")
            }
        }
    }

    @ViewBuilder private var reminders: some View {
        Section {
            Toggle("Reminders on this iPhone", isOn: $localOn)
                .onChange(of: localOn) { _, on in Task { await setLocal(on) } }
            if localOn && permission == .denied {
                Button("Allow notifications in iOS Settings") {
                    if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
                }
            }
            if let s = model.settings {
                ForEach(offsetChoices, id: \.0) { m, label in
                    Button {
                        Task { await toggleOffset(m, current: s.reminderOffsets) }
                    } label: {
                        HStack {
                            Text(label).foregroundStyle(DR.ink)
                            Spacer()
                            if s.reminderOffsets.contains(m) { Image(systemName: "checkmark").foregroundStyle(DR.accent) }
                        }
                    }
                    .accessibilityAddTraits(s.reminderOffsets.contains(m) ? .isSelected : [])
                }
            }
        } header: {
            Text("Reminders")
        } footer: {
            Text(localOn
                 ? (permission == .denied
                    ? "Notifications are off for Due Reminder in iOS Settings, so nothing can be shown."
                    : "This iPhone schedules them itself, so they arrive with the app closed. \(pending) are scheduled now. Done tasks stop reminding. A course or task can override these defaults.")
                 : "Turned off on this iPhone. Email and browser reminders from the web app are unchanged.")
        }
    }

    @ViewBuilder private func term(_ s: Settings) -> some View {
        Section {
            Picker("Current term", selection: Binding(get: { model.currentTermId ?? "" }, set: { id in Task { await save(["currentTermId": id.isEmpty ? nil : id]) } })) {
                Text("None").tag("")
                ForEach(model.terms) { t in Text(t.name).tag(t.id) }
            }
            TextField("School", text: $school)
                .textContentType(.organizationName)
                .submitLabel(.done)
                .onSubmit { Task { await save(["school": school.isEmpty ? nil : school]) } }
            ForEach(offeredPresets) { p in
                Button("Add \(p.name) from \(p.school)") {
                    Task { await addPreset(p) }
                }
            }
            Button("Add a term…") { addingTerm = true }
        } header: {
            Text("Term")
        } footer: {
            Text("Turns “Week 5” and “finals week” in syllabi into real dates, and labels weeks in Upcoming and Calendar.")
        }
    }

    private var offeredPresets: [TermPreset] {
        let key = schoolKey(school)
        guard !key.isEmpty else { return [] }
        return model.presets.filter { p in
            p.schools.contains { schoolKey($0) == key } && !model.terms.contains { $0.name == p.name && $0.startDate == p.startDate }
        }
    }

    // MARK: Actions

    private func binding(_ value: Bool, _ key: String) -> Binding<Bool> {
        Binding(get: { value }, set: { v in Task { await save([key: v]) } })
    }

    private func save(_ patch: [String: Any?]) async {
        do {
            let s: Settings = try await model.api.patch("/api/settings", patch)
            model.settings = s
            await model.changed()
            await refreshState()
        } catch { model.show(model.handle(error)) }
    }

    private func addPreset(_ p: TermPreset) async {
        do {
            let _: OK = try await model.api.post("/api/terms", ["presetId": p.id, "makeCurrent": true])
            model.show("\(p.name) added")
            await model.changed()
        } catch { model.show(model.handle(error)) }
    }

    private func toggleOffset(_ m: Int, current: [Int]) async {
        var next = Set(current)
        if next.contains(m) { next.remove(m) } else { next.insert(m) }
        await save(["reminderOffsets": Array(next).sorted(by: >)])
    }

    private func setLocal(_ on: Bool) async {
        Reminders.shared.enabled = on
        if on && permission == .notDetermined { await Reminders.shared.requestPermission() }
        await Reminders.shared.refresh(model)
        await refreshState()
    }

    private func refreshState() async {
        permission = await Reminders.shared.authorizationStatus()
        pending = await UNUserNotificationCenter.current().pendingNotificationRequests().filter { $0.identifier.hasPrefix("dr.") }.count
    }

    private func deleteAccount() async {
        deleting = true
        defer { deleting = false }
        do { try await model.deleteAccount() }
        catch { model.show(model.handle(error)) }
    }
}

/// A term with its own dates (when the school's calendar isn't offered).
struct TermSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var start = Date()
    @State private var end = Date().addingTimeInterval(86_400 * 77)
    @State private var hasWeek1 = false
    @State private var week1 = Date()
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Name, like Spring 2027", text: $name)
                    DatePicker("Starts", selection: $start, displayedComponents: .date)
                    DatePicker("Ends", selection: $end, in: start..., displayedComponents: .date)
                    Toggle("Week 1 starts on a different day", isOn: $hasWeek1)
                    if hasWeek1 { DatePicker("Week 1 starts", selection: $week1, displayedComponents: .date) }
                }
                .environment(\.timeZone, model.clock.tz)
                if let error { Text(error).foregroundStyle(DR.danger).font(.drSmall) }
            }
            .navigationTitle("Add a term")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Add") { Task { await add() } }.disabled(name.trimmingCharacters(in: .whitespaces).isEmpty || busy)
                }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func add() async {
        busy = true
        defer { busy = false }
        let clock = model.clock
        do {
            let _: OK = try await model.api.post("/api/terms", [
                "name": name.trimmingCharacters(in: .whitespaces),
                "startDate": clock.dayKey(start),
                "endDate": clock.dayKey(end),
                // Week numbers count from week 1 (the term's first day unless the school says otherwise).
                "week1Start": clock.dayKey(hasWeek1 ? week1 : start),
                "timezone": clock.tz.identifier,
                "makeCurrent": true,
            ])
            model.show("\(name) added")
            await model.changed()
            dismiss()
        } catch { self.error = model.handle(error) }
    }
}
