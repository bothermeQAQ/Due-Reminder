import SwiftUI
import UserNotifications

/// First-run setup (the web's /welcome): school and term, Canvas, courses, course materials and
/// reminders. Every step is optional, and everything can be changed later in Settings.
struct SetupView: View {
    @Environment(AppModel.self) private var model
    @State private var step = 0
    @State private var finishing = false
    @State private var canvasConnected = false
    @State private var sheet: SourcesView.SourceSheet?
    @State private var editingCourse: Course?
    @State private var permission: UNAuthorizationStatus = .notDetermined
    @State private var asked = false

    private let steps = ["School and term", "Canvas", "Your courses", "Course materials", "Reminders"]

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Step \(step + 1) of \(steps.count)").font(.drMeta.weight(.medium)).foregroundStyle(DR.accentText)
                        ProgressView(value: Double(step + 1), total: Double(steps.count)).tint(DR.accent)
                        Text(title).font(.drTitle).tracking(-0.9).foregroundStyle(DR.ink).padding(.top, 6)
                        Text(subtitle).font(.drBody).foregroundStyle(DR.ink2).fixedSize(horizontal: false, vertical: true)
                    }
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets(top: 8, leading: 4, bottom: 4, trailing: 4))
                }
                content
            }
            .scrollContentBackground(.hidden)
            .background(DR.sidebar)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    if step > 0 { Button("Back") { withAnimation { step -= 1 } }.disabled(finishing) }
                }
                ToolbarItem(placement: .principal) { LogoMark(size: 24).accessibilityHidden(true) }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Skip setup") { Task { await finish() } }.disabled(finishing)
                }
            }
            .safeAreaInset(edge: .bottom) { bottomBar }
            .sheet(item: $sheet) { s in
                Group {
                    switch s {
                    case .canvas: CanvasFeedSheet()
                    case .link: LinkSheet(sheet: false)
                    case .sheetLink: LinkSheet(sheet: true)
                    case .importFile(let kind): ImportSheet(startWithPaste: false, kind: kind)
                    case .paste(let kind): ImportSheet(startWithPaste: true, kind: kind)
                    }
                }
                .environment(model)
            }
            .sheet(item: $editingCourse) { c in CourseEditSheet(course: c).environment(model) }
            .task { await refresh() }
            .task(id: model.revision) { await refreshCanvas() }
        }
    }

    private var title: String {
        switch step {
        case 0: "Where do you study?"
        case 1: "Connect Canvas"
        case 2: "Your courses"
        case 3: "Course materials"
        default: "Reminders"
        }
    }

    private var subtitle: String {
        switch step {
        case 0: "Pick your school and current term. Everything here is optional and can be changed later in Settings."
        case 1: "If your school uses Canvas, Due Reminder reads your assignments from its private calendar feed and keeps checking for changes. No password or school approval is needed."
        case 2: model.courses.isEmpty ? "No courses yet. They appear by themselves when Canvas or a syllabus mentions them." : "These came from your sources. Give each a name and colour, and mark any you’ve already finished."
        case 3: "Add a syllabus, a course website or a shared schedule. You review what Due Reminder finds before anything is added."
        default: "Your iPhone reminds you before each deadline, even with the app closed."
        }
    }

    @ViewBuilder private var content: some View {
        switch step {
        case 0:
            SchoolTermSections()
            timeZone
        case 1:
            if canvasConnected {
                Section {
                    Label("Canvas is connected. Your assignments are syncing.", systemImage: "checkmark.circle.fill")
                        .foregroundStyle(DR.leaf)
                }
            } else {
                CanvasConnectSections { canvasConnected = true }
                Section {
                    Text("Courses on another platform? You can import a syllabus or add a course website in a later step, or add deadlines yourself.")
                        .font(.drSmall).foregroundStyle(DR.ink3)
                }
            }
        case 2:
            if !model.courses.isEmpty {
                Section {
                    ForEach(model.courses) { c in
                        Button { editingCourse = c } label: {
                            HStack(spacing: 12) {
                                CourseDot(color: c.color, size: 12)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(c.code).font(.drBody.weight(.medium)).foregroundStyle(DR.ink)
                                    Text(c.name ?? "Add a name").font(.drMeta).foregroundStyle(c.name == nil ? DR.accentText : DR.ink3)
                                }
                                Spacer()
                                if c.hidden || c.archived { Text("Finished").font(.drMeta).foregroundStyle(DR.ink3) }
                                Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(DR.ink3)
                            }
                        }
                    }
                } footer: {
                    Text("Tap a course to change its name, colour or reminders.")
                }
            }
        case 3:
            Section {
                Button { sheet = .importFile("syllabus") } label: { Label("Import a syllabus", systemImage: "doc.text") }
                Button { sheet = .link } label: { Label("Add a course website or GitHub", systemImage: "globe") }
                Button { sheet = .sheetLink } label: { Label("Link a shared Google Sheet", systemImage: "tablecells") }
                Button { sheet = .paste("class_post") } label: { Label("Paste a class announcement", systemImage: "text.bubble") }
            } footer: {
                Text("Syllabus PDFs (text or scanned), calendars, spreadsheets and saved Gradescope pages all work. You can add more any time from More › Sources.")
            }
            if let n = model.summary?.review, n > 0 {
                Section {
                    Label("\(n) item\(n == 1 ? "" : "s") waiting for your review", systemImage: "tray.and.arrow.down")
                        .foregroundStyle(DR.warn)
                }
            }
        default:
            Section {
                if permission == .authorized || permission == .provisional || permission == .ephemeral {
                    Label("Reminders are on", systemImage: "checkmark.circle.fill").foregroundStyle(DR.leaf)
                } else if permission == .denied {
                    Text("Notifications are off for Due Reminder. You can turn them on in iOS Settings at any time.")
                        .font(.drSmall).foregroundStyle(DR.ink2)
                    Button("Open iOS Settings") {
                        if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
                    }
                } else {
                    Button { Task { await allow() } } label: {
                        Label("Turn on reminders", systemImage: "bell.badge")
                            .font(.drBody.weight(.semibold))
                            .foregroundStyle(DR.accentText)
                    }
                }
            } footer: {
                Text("Reminders come 1 week, 3 days, 1 day, 12 hours and 1 hour before each deadline. Change the timing for everything in Settings, or for one course or task.")
            }
        }
    }

    @ViewBuilder private var timeZone: some View {
        if let me = model.me {
            let device = TimeZone.current.identifier
            Section {
                LabeledContent("Time zone", value: me.timezone.replacingOccurrences(of: "_", with: " "))
                if device != me.timezone {
                    Button("Use this iPhone’s time zone (\(device.replacingOccurrences(of: "_", with: " ")))") {
                        Task { try? await model.saveSettings(["timezone": device]) }
                    }
                }
            } footer: {
                Text("Deadlines show in this time zone on every device.")
            }
        }
    }

    private var bottomBar: some View {
        VStack(spacing: 0) {
            Divider().overlay(DR.line)
            Button {
                if step == steps.count - 1 { Task { await finish() } } else { withAnimation { step += 1 } }
            } label: {
                HStack {
                    if finishing { ProgressView().tint(DR.actionInk) }
                    Text(nextLabel)
                }
            }
            .buttonStyle(.dr(.primary, full: true))
            .disabled(finishing)
            .padding(.horizontal, 20)
            .padding(.vertical, 12)
        }
        .background(.bar)
    }

    private var nextLabel: String {
        switch step {
        case 1 where !canvasConnected: "Continue without Canvas"
        case steps.count - 1: "Go to Today"
        default: "Continue"
        }
    }

    private func refresh() async {
        permission = await Reminders.shared.authorizationStatus()
        await refreshCanvas()
    }

    private func refreshCanvas() async {
        guard let catalog: [CatalogEntry] = try? await model.api.get("/api/integrations", cache: false) else { return }
        canvasConnected = catalog.contains { $0.kind == "canvas" && $0.connections.contains { $0.kind == "canvas_ics" } }
    }

    private func allow() async {
        Reminders.shared.enabled = true
        await Reminders.shared.requestPermission()
        permission = await Reminders.shared.authorizationStatus()
    }

    private func finish() async {
        finishing = true
        defer { finishing = false }
        await model.finishSetup()
    }
}
