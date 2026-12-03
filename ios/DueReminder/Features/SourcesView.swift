import SwiftUI
import UniformTypeIdentifiers

/// Sources (src/app/(app)/sources/page.tsx): what's connected, its state, and how to add more.
struct SourcesView: View {
    @Environment(AppModel.self) private var model
    @State private var catalog: [CatalogEntry]?
    @State private var error: String?
    @State private var sheet: SourceSheet?
    @State private var syncing: Set<String> = []
    @State private var removing: Integration?

    enum SourceSheet: Identifiable {
        case canvas, link, sheetLink, importFile(String), paste(String)
        var id: String {
            switch self {
            case .canvas: "canvas"
            case .link: "link"
            case .sheetLink: "sheet"
            case .importFile(let k): "file-\(k)"
            case .paste(let k): "paste-\(k)"
            }
        }
    }

    var body: some View {
        PageList {
            if let catalog {
                ForEach(catalog) { entry in section(entry) }
            } else {
                LoadState(error: error, loading: true) { await load() }
            }
        }
        .navigationTitle("Sources")
        .refreshable { await load() }
        .task(id: model.revision) { await load() }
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
        .confirmationDialog(removing.map { "Remove \($0.label)?" } ?? "", isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }), titleVisibility: .visible, presenting: removing) { c in
            Button("Remove, keep its tasks", role: .destructive) { Task { await remove(c, deleteData: false) } }
            Button("Remove and delete its tasks", role: .destructive) { Task { await remove(c, deleteData: true) } }
        } message: { _ in
            Text("Due Reminder stops checking it and deletes its saved link or token. Tasks it found stay unless you delete them too.")
        }
    }

    @ViewBuilder private func section(_ e: CatalogEntry) -> some View {
        Section {
            Text(e.summary).font(.drSmall).foregroundStyle(DR.ink2).listRowSeparator(.hidden)
            ForEach(e.connections) { c in
                connection(c)
                    .swipeActions(edge: .trailing) {
                        Button(role: .destructive) { removing = c } label: { Label("Remove", systemImage: "trash") }
                    }
                    .contextMenu {
                        Button { Task { await sync(c) } } label: { Label("Sync now", systemImage: "arrow.clockwise") }
                        Button(role: .destructive) { removing = c } label: { Label("Remove…", systemImage: "trash") }
                    }
            }
            actions(e)
        } header: {
            HStack {
                Text(e.name).font(.headline).foregroundStyle(DR.ink)
                Spacer()
                let s = overall(e)
                StatusLine(tone: s.0, text: s.1)
            }
            .textCase(nil)
            .padding(.top, 12)
        }
        .listSectionSeparator(.hidden)
    }

    private func overall(_ e: CatalogEntry) -> (StatusLine.Tone, String) {
        let list = e.connections
        if e.status == "configuration_required" && list.isEmpty { return (.off, "Not set up on this server") }
        if list.isEmpty {
            return ["syllabus", "class_post", "spreadsheet", "gradescope"].contains(e.kind) ? (.info, "Import") : (.off, "Not connected")
        }
        if list.contains(where: { $0.status == "authorization_required" }) { return (.error, "Needs you to sign in again") }
        if list.contains(where: { $0.status == "error" }) { return (.error, "A connection is failing") }
        if list.contains(where: { $0.status == "syncing" }) { return (.info, "Syncing") }
        if list.contains(where: { $0.status == "configuration_required" && $0.kind == "web" }) { return (.warn, "Can’t open a link") }
        if list.contains(where: { $0.status != "connected" || $0.lastSyncedAt == nil }) { return (.off, "Waiting for sync") }
        return (.ok, list.count == 1 ? "Working" : "\(list.count) connections working")
    }

    /// The web's connectionState(): never "Working" unless the last sync worked.
    private func state(_ c: Integration) -> (StatusLine.Tone, String) {
        if syncing.contains(c.id) { return (.info, "Syncing now…") }
        switch c.status {
        case "syncing": return (.info, "Syncing now…")
        case "authorization_required": return (.error, "Needs you to sign in again")
        case "configuration_required": return c.kind == "web" ? (.warn, "Can’t open this link") : (.off, "Needs setup on the server")
        case "error": return (.error, c.lastSyncedAt != nil ? "Couldn’t sync · last worked \(Relative.ago(c.lastSyncedAt))" : "Couldn’t sync yet")
        default:
            if c.kind == "web", c.config["reviewed"]?.bool != true { return (.info, "Waiting for your first review") }
            if c.lastSyncStatus == "ok", c.lastSyncedAt != nil { return (.ok, "Working · synced \(Relative.ago(c.lastSyncedAt))") }
            if c.lastSyncedAt != nil { return (.warn, "Synced \(Relative.ago(c.lastSyncedAt)) with a problem") }
            return (.off, "Not synced yet")
        }
    }

    private func connection(_ c: Integration) -> some View {
        let s = state(c)
        return VStack(alignment: .leading, spacing: 5) {
            HStack {
                Text(c.label).font(.drBody.weight(.medium)).lineLimit(2)
                Spacer()
                if syncing.contains(c.id) {
                    ProgressView()
                } else {
                    Button("Sync now") { Task { await sync(c) } }
                        .font(.drSmall.weight(.medium))
                        .buttonStyle(.borderless)
                        .disabled(c.status == "syncing")
                }
            }
            if let t = c.target { Text(t).font(.drMeta).foregroundStyle(DR.ink3).lineLimit(1).truncationMode(.middle) }
            StatusLine(tone: s.0, text: s.1 + (c.autoSync ? "" : " · automatic sync off"))
            if let err = c.lastError, c.status != "connected" { Text(err).font(.drMeta).foregroundStyle(DR.danger) }
        }
        .padding(.vertical, 4)
        .listRowSeparatorTint(DR.line)
    }

    @ViewBuilder private func actions(_ e: CatalogEntry) -> some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) { actionButtons(e) }
            VStack(alignment: .leading, spacing: 8) { actionButtons(e) }
        }
        .font(.drSmall)
        .listRowSeparator(.hidden)
    }

    @ViewBuilder private func actionButtons(_ e: CatalogEntry) -> some View {
        switch e.kind {
        case "canvas":
            if !e.connections.contains(where: { $0.kind == "canvas_ics" }) {
                Button("Connect calendar feed") { sheet = .canvas }.buttonStyle(.drPrimary)
            }
        case "web": Button("Add a website") { sheet = .link }.buttonStyle(.drPrimary)
        case "spreadsheet":
            Button("Link a sheet") { sheet = .sheetLink }.buttonStyle(.drPrimary)
            Button("Import a file") { sheet = .importFile("spreadsheet") }.buttonStyle(.drSecondary)
        case "class_post": Button("Paste an announcement") { sheet = .paste("class_post") }.buttonStyle(.drPrimary)
        case "syllabus":
            Button("Import a file") { sheet = .importFile("syllabus") }.buttonStyle(.drPrimary)
            Button("Paste text") { sheet = .paste("syllabus") }.buttonStyle(.drSecondary)
        case "gradescope":
            Button("Import a saved page") { sheet = .importFile("gradescope") }.buttonStyle(.drPrimary)
            Button("Paste the table") { sheet = .paste("gradescope") }.buttonStyle(.drSecondary)
        case "gmail":
            if e.status == "configuration_required" {
                Text("Gmail needs a Google sign-in client on the server first. You can import .eml files or paste an email meanwhile.")
                    .font(.drMeta).foregroundStyle(DR.ink3)
            } else if e.connections.isEmpty {
                Text("Connect Gmail from the web app, where Google’s sign-in runs. It then syncs here too.")
                    .font(.drMeta).foregroundStyle(DR.ink3)
            }
        default: EmptyView()
        }
    }

    private func load() async {
        do { catalog = try await model.api.get("/api/integrations"); error = nil }
        catch is CancellationError {}
        catch { if catalog == nil { self.error = model.handle(error) } else { model.show(model.handle(error)) } }
    }

    private struct SyncResult: Decodable { let status: String; let error: String? }

    private func sync(_ c: Integration) async {
        syncing.insert(c.id)
        defer { syncing.remove(c.id) }
        do {
            // A sync that fails still answers 200, with status "error" and the reason.
            let r: SyncResult = try await model.api.post("/api/integrations/\(c.id)/sync", timeout: APIClient.slow)
            switch r.status {
            case "ok": model.show("\(c.label) synced")
            case "busy": model.show("\(c.label) is already syncing")
            default: model.show("Couldn’t sync \(c.label): \(r.error ?? "unknown problem")")
            }
            await model.changed()
        } catch { model.show(model.handle(error)); await load() }
    }

    private func remove(_ c: Integration, deleteData: Bool) async {
        removing = nil
        do {
            let _: OK = try await model.api.delete("/api/integrations/\(c.id)\(deleteData ? "?deleteData=1" : "")")
            model.show("Removed \(c.label)")
            await model.changed()
        } catch { model.show(model.handle(error)) }
    }
}

/// Paste the private Canvas Calendar Feed link. It goes straight to the server, which stores it encrypted.
struct CanvasFeedSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var url = ""
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("https://…/feeds/calendars/user_….ics", text: $url)
                        .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                        .textContentType(.URL)
                        .submitLabel(.go)
                        .onSubmit { Task { await connect() } }
                } footer: {
                    Text("In Canvas, open Calendar and choose Calendar Feed, then copy the link. It is private: Due Reminder stores it encrypted and only shows a shortened version. No password or school approval is needed.")
                }
                if let error { Text(error).foregroundStyle(DR.danger).font(.drSmall) }
                if busy { HStack { ProgressView(); Text("Connecting and reading your calendar…").foregroundStyle(DR.ink2) } }
            }
            .navigationTitle("Canvas calendar feed")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Connect") { Task { await connect() } }.disabled(url.count < 10 || busy)
                }
            }
            .interactiveDismissDisabled(busy)
        }
    }

    private func connect() async {
        guard url.count >= 10, !busy else { return }
        busy = true
        error = nil
        defer { busy = false }
        do {
            let _: OK = try await model.api.post("/api/integrations/canvas-ics", ["url": url.trimmingCharacters(in: .whitespacesAndNewlines)], timeout: APIClient.slow)
            url = ""
            model.show("Canvas connected. The first sync is running.")
            await model.changed()
            dismiss()
        } catch { self.error = model.handle(error) }
    }
}

/// A public course page, GitHub repository, or shared Google Sheet, checked for edits.
struct LinkSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let sheet: Bool
    @State private var url = ""
    @State private var course = ""
    @State private var busy = false
    @State private var error: String?
    @State private var reviewBatch: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField(sheet ? "https://docs.google.com/spreadsheets/d/…" : "https://… or https://github.com/…", text: $url)
                        .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                        .textContentType(.URL)
                    TextField("Course code (optional)", text: $course).textInputAutocapitalization(.characters).autocorrectionDisabled()
                } footer: {
                    Text(sheet
                         ? "Share the sheet as “Anyone with the link” (Viewer). The first read goes to Review; after that, edits sync automatically. Include Title and Due date columns."
                         : "Public pages and repositories only. The first read goes to Review; after that, changes sync automatically and moved dates are flagged.")
                }
                if let error { Text(error).foregroundStyle(DR.danger).font(.drSmall) }
                if busy { HStack { ProgressView(); Text("Reading it…").foregroundStyle(DR.ink2) } }
            }
            .navigationTitle(sheet ? "Link a sheet" : "Add a website")
            .navigationBarTitleDisplayMode(.inline)
            .navigationDestination(item: $reviewBatch) { id in ReviewBatchView(batchId: id) { dismiss() } }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Add") { Task { await add() } }.disabled(url.count < 8 || busy)
                }
            }
            .interactiveDismissDisabled(busy)
        }
    }

    private struct Added: Decodable { let batchId: String? }

    private func add() async {
        busy = true
        error = nil
        defer { busy = false }
        do {
            var body: [String: Any?] = ["url": url.trimmingCharacters(in: .whitespacesAndNewlines), "courseCode": course.isEmpty ? nil : course]
            if sheet { body["sheet"] = true }
            let r: Added = try await model.api.post("/api/integrations/web", body, timeout: APIClient.slow)
            await model.changed()
            if let id = r.batchId { reviewBatch = id } else { model.show("Added. No deadlines found on it yet."); dismiss() }
        } catch { self.error = model.handle(error) }
    }
}

/// Import a file (syllabus PDF, .ics, .eml, CSV…) or paste text. Everything goes to Review first.
struct ImportSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var paste: Bool
    @State private var textKind: String
    @State private var platform = "Ed Discussion"
    @State private var text = ""
    @State private var course = ""
    @State private var postedOn = Date()
    @State private var picking = false
    @State private var busy = false
    @State private var error: String?
    @State private var reviewBatch: String?

    init(startWithPaste: Bool = false, kind: String = "syllabus") {
        _paste = State(initialValue: startWithPaste)
        _textKind = State(initialValue: ["syllabus", "email", "class_post", "spreadsheet", "gradescope"].contains(kind) ? kind : "syllabus")
    }

    private let kinds = [("syllabus", "Syllabus or schedule"), ("email", "Email"), ("class_post", "Class announcement"), ("spreadsheet", "Spreadsheet cells"), ("gradescope", "Gradescope assignments table")]
    private let platforms = ["Ed Discussion", "Piazza", "Microsoft Teams", "Other class forum"]
    private let types: [UTType] = [.pdf, .plainText, .commaSeparatedText, .tabSeparatedText, .html, .emailMessage, UTType(filenameExtension: "ics") ?? .data, UTType(filenameExtension: "md") ?? .plainText, UTType(filenameExtension: "tsv") ?? .plainText]

    var body: some View {
        NavigationStack {
            Form {
                Picker("How", selection: $paste) {
                    Text("Upload a file").tag(false)
                    Text("Paste text").tag(true)
                }
                .pickerStyle(.segmented)
                .listRowBackground(Color.clear)

                if paste {
                    Section {
                        Picker("What are you pasting?", selection: $textKind) {
                            ForEach(kinds, id: \.0) { Text($0.1).tag($0.0) }
                        }
                        if textKind == "class_post" {
                            Picker("Posted in", selection: $platform) { ForEach(platforms, id: \.self) { Text($0) } }
                            DatePicker("Posted on", selection: $postedOn, in: ...Date(), displayedComponents: .date)
                                .environment(\.timeZone, model.clock.tz)
                        }
                        ZStack(alignment: .topLeading) {
                            if text.isEmpty {
                                Text(placeholder).font(.drSmall).foregroundStyle(DR.ink3).padding(.top, 8).padding(.leading, 4).accessibilityHidden(true)
                            }
                            TextEditor(text: $text)
                                .font(.drSmall)
                                .frame(minHeight: 180)
                                .scrollContentBackground(.hidden)
                                .accessibilityLabel("Text to import")
                        }
                    } footer: {
                        if textKind == "email" { Text("Email AI extraction requires both permissions in your web settings.") }
                        if textKind == "spreadsheet" { Text("Include Title and Due date headers. Course and Time are optional.") }
                    }
                } else {
                    Section {
                        Button { picking = true } label: { Label("Choose files", systemImage: "doc.badge.plus") }
                    } footer: {
                        Text("Syllabus PDFs (text or scanned), .ics calendars, .eml emails, saved Gradescope pages and CSV/TSV schedules. Up to 5 files; PDFs up to 15 MB, others up to 5 MB.")
                    }
                }
                Section {
                    TextField("Course code (optional)", text: $course).textInputAutocapitalization(.characters).autocorrectionDisabled()
                }
                if let error { Text(error).foregroundStyle(DR.danger).font(.drSmall) }
                if busy { HStack { ProgressView(); Text("Reading… scanned PDFs can take a minute.").foregroundStyle(DR.ink2) } }
            }
            .navigationTitle("Import")
            .navigationBarTitleDisplayMode(.inline)
            .navigationDestination(item: $reviewBatch) { id in ReviewBatchView(batchId: id) { dismiss() } }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                if paste {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Find deadlines") { Task { await submitText() } }.disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).count < 5 || busy)
                    }
                }
            }
            .fileImporter(isPresented: $picking, allowedContentTypes: types, allowsMultipleSelection: true) { result in
                switch result {
                case .success(let urls): Task { await upload(urls) }
                case .failure(let e): error = e.localizedDescription
                }
            }
            .interactiveDismissDisabled(busy)
        }
    }

    private var placeholder: String {
        switch textKind {
        case "class_post": "Paste one instructor post, including the assignment name and what changed."
        case "spreadsheet": "Title\tDue date\tCourse\nLab 2\t2027-03-12\tBIO 101"
        case "email": "From: Instructor <instructor@example.edu>\nSubject: Assignment 8 extended\n\nAssignment 8 is now due Sunday at 11:59 PM…"
        case "gradescope": "Copy the assignments table from your Gradescope course page and paste it here."
        default: "Paste the schedule or the whole syllabus."
        }
    }

    private struct TextResult: Decodable { let batchId: String }
    private struct UploadResult: Decodable { struct R: Decodable { let batchId: String }; let results: [R] }

    private func submitText() async {
        busy = true
        error = nil
        defer { busy = false }
        do {
            var body: [String: Any?] = ["kind": textKind, "text": text, "courseCode": course.isEmpty ? nil : course]
            if textKind == "class_post" {
                body["platform"] = platform
                body["referenceDate"] = model.clock.dayKey(postedOn)
            }
            let r: TextResult = try await model.api.post("/api/imports/text", body, timeout: APIClient.slow)
            text = ""
            await model.changed()
            reviewBatch = r.batchId
        } catch { self.error = model.handle(error) }
    }

    private func upload(_ urls: [URL]) async {
        guard urls.count <= 5 else { error = "Select up to five files per import."; return }
        busy = true
        error = nil
        defer { busy = false }
        do {
            // Read the files off the main thread; check the server's size limits first.
            let files = try await Task.detached(priority: .userInitiated) { () throws -> [(name: String, data: Data, type: String)] in
                try urls.map { url in
                    let scoped = url.startAccessingSecurityScopedResource()
                    defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                    let isPdf = url.pathExtension.lowercased() == "pdf"
                    let limit = (isPdf ? 15 : 5) * 1024 * 1024
                    let reader = try FileHandle(forReadingFrom: url)
                    defer { try? reader.close() }
                    let data = try reader.read(upToCount: limit + 1) ?? Data()
                    if data.count > limit {
                        throw APIError(status: 0, message: "\(url.lastPathComponent) is too large (\(isPdf ? "PDFs up to 15 MB" : "up to 5 MB")).")
                    }
                    if data.isEmpty { throw APIError(status: 0, message: "\(url.lastPathComponent) is empty.") }
                    let type = UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
                    return (url.lastPathComponent, data, type)
                }
            }.value
            var fields = ["kind": "auto"]
            if !course.isEmpty { fields["courseCode"] = course }
            let r: UploadResult = try await model.api.upload("/api/imports/upload", files: files, fields: fields)
            await model.changed()
            if r.results.count == 1 { reviewBatch = r.results[0].batchId }
            else { model.show("\(r.results.count) imports are ready to review in More › Review"); dismiss() }
        } catch { self.error = model.handle(error) }
    }
}
