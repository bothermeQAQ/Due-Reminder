import SwiftUI
import UniformTypeIdentifiers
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
    @State private var name = ""
    @State private var changingPassword = false
    @State private var confirmDeleteTasks = false
    @State private var calendarBusy = false
    @State private var exporting = false
    @State private var exportFile: ExportFile?
    @State private var showExporter = false

    private let offsetChoices = [(10080, "1 week before"), (4320, "3 days before"), (1440, "1 day before"), (720, "12 hours before"), (180, "3 hours before"), (60, "1 hour before"), (15, "15 minutes before")]
    private let intervals = [(15, "Every 15 minutes"), (30, "Every 30 minutes"), (60, "Every hour"), (180, "Every 3 hours"), (360, "Every 6 hours"), (0, "Only when I press Sync")]

    var body: some View {
        Form {
            account
            reminders
            if let s = model.settings {
                SchoolTermSections()
                Section {
                    Toggle("Deadline changes", isOn: binding(s.changeAlerts, "changeAlerts"))
                    Toggle("Overdue tasks", isOn: binding(s.overdueAlerts, "overdueAlerts"))
                    Toggle("New tasks from sources", isOn: binding(s.newTaskAlerts, "newTaskAlerts"))
                } header: {
                    Text("Alerts in Notifications")
                } footer: {
                    Text("Shown in More › Notifications. Due-date reminders are set above.")
                }
                Section {
                    Picker("Check sources", selection: Binding(get: { s.syncIntervalMinutes }, set: { v in Task { await save(["syncIntervalMinutes": v]) } })) {
                        ForEach(intervals, id: \.0) { Text($0.1).tag($0.0) }
                    }
                    Picker("Add without review", selection: Binding(get: { thresholdChoice(s.autoImportThreshold) }, set: { v in Task { await save(["autoImportThreshold": v]) } })) {
                        ForEach(thresholds, id: \.0) { Text($0.1).tag($0.0) }
                    }
                } header: {
                    Text("Sync")
                } footer: {
                    Text("Dates Due Reminder is sure about go straight to your list; the rest wait in Review.")
                }
                calendarExport(s)
                privacy(s)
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
                    Button("Change password") { changingPassword = true }
                    Button {
                        Task { await export() }
                    } label: {
                        HStack {
                            Text("Export your data")
                            if exporting { Spacer(); ProgressView() }
                        }
                    }
                    .disabled(exporting)
                }
                Button("Sign out") { confirmSignOut = true }
            }
            if model.me?.isDemo == false {
                Section {
                    Button("Delete account…", role: .destructive) { confirmDelete = true }
                        .disabled(deleting)
                } footer: {
                    Text("Deletes your account, tasks, imports and connections. Connected Google access is revoked. This can’t be undone.")
                }
            }
        }
        .tint(DR.accent)
        .scrollContentBackground(.hidden)
        .background(DR.sidebar)
        .navigationTitle("Settings")
        .task { await refreshState(); name = model.settings?.user.name ?? model.me?.name ?? "" }
        .sheet(isPresented: $changingPassword) { ChangePasswordSheet().environment(model) }
        .fileExporter(isPresented: $showExporter, document: exportFile, contentType: .json, defaultFilename: "due-reminder-export-\(Date().formatted(.iso8601.year().month().day()))") { result in
            if case .success = result { model.show("Your data was saved") }
            exportFile = nil
        }
        .confirmationDialog("Sign out of Due Reminder on this iPhone?", isPresented: $confirmSignOut, titleVisibility: .visible) {
            Button("Sign out", role: .destructive) { Task { await model.signOut() } }
        } message: {
            Text("Reminders scheduled on this iPhone are removed. Your tasks stay in your account.")
        }
        .alert("Delete all your tasks?", isPresented: $confirmDeleteTasks) {
            Button("Delete all tasks", role: .destructive) { Task { await deleteAllTasks() } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Every task, import and its history is deleted. Your account, courses, terms and connections stay. This can’t be undone.")
        }
        .alert("Delete your account?", isPresented: $confirmDelete) {
            Button("Delete account", role: .destructive) { Task { await deleteAccount() } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Your account, tasks, imports and source connections are deleted for good. Export your data first if you want a copy.")
        }
    }

    private func export() async {
        exporting = true
        defer { exporting = false }
        do {
            exportFile = ExportFile(data: try await model.exportData())
            showExporter = true
        } catch {
            model.show("Couldn’t export your data. " + model.handle(error))
        }
    }

    // MARK: Sections

    @ViewBuilder private var account: some View {
        if let me = model.me {
            Section {
                if !me.isDemo {
                    LabeledContent("Name") {
                        TextField("Your name", text: $name)
                            .multilineTextAlignment(.trailing)
                            .textContentType(.name)
                            .submitLabel(.done)
                            .onSubmit { Task { await save(["name": name.trimmingCharacters(in: .whitespaces).isEmpty ? nil : name.trimmingCharacters(in: .whitespaces)]); model.show("Name saved") } }
                    }
                }
                LabeledContent("Email", value: me.isDemo ? "Sample workspace" : me.email)
                LabeledContent("Time zone", value: me.timezone.replacingOccurrences(of: "_", with: " "))
                let device = TimeZone.current.identifier
                if device != me.timezone, !me.isDemo {
                    Button("Use this iPhone’s time zone (\(device.replacingOccurrences(of: "_", with: " ")))") {
                        Task { await save(["timezone": device]); model.show("Dates now show in \(device.replacingOccurrences(of: "_", with: " "))") }
                    }
                }
                if SignInView.canChooseServer {
                    LabeledContent("Server", value: model.api.serverLabel)
                }
            } header: {
                Text("Account")
            } footer: {
                Text("Dates show in your account’s time zone on every device, so a deadline falls on the same day everywhere.")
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
                 : "Turned off on this iPhone. Reminders on your other devices are unchanged.")
        }
    }

    private let thresholds: [(Double, String)] = [(1.0, "Never, review everything"), (0.9, "When very sure"), (0.8, "When sure"), (0.7, "When fairly sure")]
    private func thresholdChoice(_ v: Double) -> Double { thresholds.map(\.0).min { abs($0 - v) < abs($1 - v) } ?? 0.8 }

    @ViewBuilder private func calendarExport(_ s: Settings) -> some View {
        Section {
            if let path = s.calendarFeedPath, let web = URL(string: path, relativeTo: model.serverURL)?.absoluteURL {
                Button {
                    var c = URLComponents(url: web, resolvingAgainstBaseURL: false)
                    c?.scheme = "webcal"
                    if let u = c?.url { openURL(u) }
                } label: { Label("Subscribe in Calendar", systemImage: "calendar.badge.plus") }
                ShareLink(item: web) { Label("Share the subscription link", systemImage: "square.and.arrow.up") }
                Button("Make a new link", role: .destructive) { Task { await setCalendar(true) } }.disabled(calendarBusy)
                Button("Turn off", role: .destructive) { Task { await setCalendar(false) } }.disabled(calendarBusy)
            } else {
                Button { Task { await setCalendar(true) } } label: {
                    HStack { Label("Turn on calendar subscription", systemImage: "calendar.badge.plus"); if calendarBusy { Spacer(); ProgressView() } }
                }
                .disabled(calendarBusy || model.me?.isDemo == true)
            }
        } header: {
            Text("Calendar subscription")
        } footer: {
            Text(s.calendarFeedPath == nil
                 ? "Shows your deadlines in Apple Calendar, Google Calendar or Outlook, and keeps them up to date."
                 : "Anyone with the link can see your deadlines. Making a new link stops the old one from working.")
        }
    }

    @ViewBuilder private func privacy(_ s: Settings) -> some View {
        Section {
            if s.capabilities.aiConfigured == true {
                Toggle("Let AI help read syllabi", isOn: binding(s.allowAiProcessing ?? false, "allowAiProcessing"))
                Toggle("Also for emails I paste or import", isOn: binding(s.allowAiForGmail ?? false, "allowAiForGmail"))
                    .disabled(s.allowAiProcessing != true)
            }
            if model.me?.isDemo == false {
                Button("Delete all tasks…", role: .destructive) { confirmDeleteTasks = true }
            }
        } header: {
            Text("Privacy and data")
        } footer: {
            Text(s.capabilities.aiConfigured == true
                 ? "Off by default. When on, the text of a syllabus (or an email) is sent to the AI service only to find dates. Nothing else is shared."
                 : "Due Reminder never sells or shares your data, and has no ads or tracking.")
        }
    }

    // MARK: Actions

    private func binding(_ value: Bool, _ key: String) -> Binding<Bool> {
        Binding(get: { value }, set: { v in Task { await save([key: v]) } })
    }

    private func save(_ patch: [String: Any?]) async {
        do {
            try await model.saveSettings(patch)
            await refreshState()
        } catch { model.show(model.handle(error)) }
    }

    private struct CalendarPath: Decodable { let path: String? }

    private func setCalendar(_ on: Bool) async {
        calendarBusy = true
        defer { calendarBusy = false }
        do {
            let _: CalendarPath = try await model.api.post("/api/calendar", ["enabled": on])
            try await model.loadShared()
            model.show(on ? "Calendar subscription is on" : "Calendar subscription is off")
        } catch { model.show(model.handle(error)) }
    }

    private func deleteAllTasks() async {
        do {
            let _: OK = try await model.api.post("/api/privacy/delete-tasks")
            model.show("All tasks deleted")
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

/// The JSON export handed to the Files save sheet.
struct ExportFile: FileDocument {
    static let readableContentTypes: [UTType] = [.json]
    let data: Data

    init(data: Data) { self.data = data }
    init(configuration: ReadConfiguration) throws { data = configuration.file.regularFileContents ?? Data() }

    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper { FileWrapper(regularFileWithContents: data) }
}

/// Change password inside the app. The server signs out every device, then this one signs back in.
struct ChangePasswordSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var current = ""
    @State private var next = ""
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    SecureField("Current password", text: $current)
                        .textContentType(.password)
                    SecureField("New password", text: $next)
                        .textContentType(.newPassword)
                } footer: {
                    Text("At least 10 characters. Other devices are signed out and need the new password.")
                }
                if let error {
                    Text(error).font(.drSmall).foregroundStyle(DR.danger)
                }
            }
            .navigationTitle("Change password")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(busy) }
                ToolbarItem(placement: .confirmationAction) {
                    if busy { ProgressView() } else {
                        Button("Save") { Task { await save() } }
                            .disabled(current.isEmpty || next.count < 10)
                    }
                }
            }
        }
        .interactiveDismissDisabled(busy)
    }

    private func save() async {
        busy = true
        error = nil
        defer { busy = false }
        do {
            try await model.changePassword(current: current, next: next)
            dismiss()
            model.show("Password changed")
        } catch {
            if model.phase == .signedIn { self.error = model.handle(error) } else { dismiss(); model.show(model.handle(error)) }
        }
    }
}
