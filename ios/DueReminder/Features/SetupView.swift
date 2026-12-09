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

    // Courses come after the sources that add them.
    private let steps = ["School and term", "Canvas", "Course materials", "Your courses", "Reminders"]

    private var visibleSteps: [Int] {
        steps.indices.filter { $0 != 3 || !model.courses.isEmpty }
    }

    var body: some View {
        let progress = visibleSteps.prefix { $0 <= step }.count
        NavigationStack {
            Form {
                Section {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Step \(progress) of \(visibleSteps.count)").font(.drMeta.weight(.medium)).foregroundStyle(DR.accentText)
                        ProgressView(value: Double(progress), total: Double(visibleSteps.count)).tint(DR.accent)
                        Text(title).font(.drTitle).tracking(-0.9).foregroundStyle(DR.ink).padding(.top, 6)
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
                    if let previous = visibleSteps.last(where: { $0 < step }) {
                        Button("Back") { withAnimation { step = previous } }.disabled(finishing)
                    }
                }
                ToolbarItem(placement: .principal) { LogoMark(size: 24).accessibilityHidden(true) }
                ToolbarItem(placement: .topBarTrailing) {
                    // On the last step "Go to Today" does the same.
                    if step < steps.count - 1 {
                        Button("Skip setup") { Task { await finish() } }.disabled(finishing)
                    }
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
            .task(id: step) { permission = await Reminders.shared.authorizationStatus() }
            .task(id: model.revision) { await refreshCanvas() }
        }
    }

    private var title: String {
        switch step {
        case 0: "School and term"
        case 1: "Connect Canvas"
        case 2: "Course materials"
        case 3: "Your courses"
        default: "Reminders"
        }
    }

    @ViewBuilder private var content: some View {
        switch step {
        case 0:
            SchoolTermSections(showsHeader: false)
            timeZone
        case 1:
            if canvasConnected {
                Section {
                    Label("Canvas connected", systemImage: "checkmark.circle.fill")
                        .foregroundStyle(DR.leaf)
                }
            } else {
                CanvasConnectSections { canvasConnected = true }
            }
        case 3:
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
                }
            }
        case 2:
            Section {
                Button { sheet = .importFile("syllabus") } label: { Label("Import a syllabus", systemImage: "doc.text") }
                Button { sheet = .link } label: { Label("Add a course website or GitHub", systemImage: "globe") }
                Button { sheet = .sheetLink } label: { Label("Link a shared Google Sheet", systemImage: "tablecells") }
                Button { sheet = .paste("class_post") } label: { Label("Paste a class announcement", systemImage: "text.bubble") }
            }
            if let n = model.summary?.review, n > 0 {
                Section {
                    Label("\(n) to review", systemImage: "tray.and.arrow.down")
                        .foregroundStyle(DR.warn)
                }
            }
        default:
            Section {
                if permission == .authorized || permission == .provisional || permission == .ephemeral {
                    Label("Reminders are on", systemImage: "checkmark.circle.fill").foregroundStyle(DR.leaf)
                } else if permission == .denied {
                    Text("Notifications are off in iOS Settings.")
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
            }
        }
    }

    private var bottomBar: some View {
        VStack(spacing: 0) {
            Divider().overlay(DR.line)
            Button {
                if let next = visibleSteps.first(where: { $0 > step }) {
                    withAnimation { step = next }
                } else { Task { await finish() } }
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
