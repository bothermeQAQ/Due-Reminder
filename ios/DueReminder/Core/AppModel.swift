import Foundation
import Observation
import SwiftUI

/// App-wide state: the session, shared data the pages need (account, courses, term, counts) and
/// task actions. Pages load their own lists and reload when `revision` changes after an edit.
/// There is one instance (`shared`), so background refresh and notification taps reach it even when
/// iOS launches the app without showing a window.
@MainActor
@Observable
final class AppModel {
    enum Phase { case launching, signedOut, signedIn }

    static let shared = AppModel()

    let api = APIClient()
    var phase: Phase = .launching
    var me: AppUser?
    var courses: [Course] = []
    var terms: [Term] = []
    var presets: [TermPreset] = []
    /// The school picked from the U.S. list (Settings › School and term), its published terms, and
    /// typical dates for its calendar system when it has none.
    var school: School?
    var schoolPresets: [TermPreset] = []
    var typicalTerms: [TermTemplate] = []
    var currentTermId: String?
    /// A new account (or one that never finished setup) sees the setup steps before the workspace.
    var needsSetup = false
    var summary: Summary?
    var settings: Settings?
    /// Bumped after every change so visible pages reload.
    var revision = 0
    @ObservationIgnored var copyRequestID: UUID?
    /// Task opened from a notification, search or link.
    var openTaskId: String?
    var toast: Toast?
    /// The last page shown came from the saved copy, not the server.
    var offline = false
    /// Done/not-done shown at once, before the server answers.
    var doneOverrides: [String: Bool] = [:]
    /// A class chat fills the screen: the phone tab bar steps aside while one is open.
    var chatOpen = false
    private var lastLoaded = Date.distantPast

    struct Toast: Identifiable, Equatable {
        let id = UUID()
        let text: String
        var undo: (() async -> Void)?
        static func == (a: Toast, b: Toast) -> Bool { a.id == b.id }
    }

    private init() {
        api.onSessionExpired = { [weak self] in self?.resetAccount() }
        api.onOfflineChange = { [weak self] offline in
            if self?.offline != offline { self?.offline = offline }
        }
    }

    var clock: Clock { Clock(me?.timezone ?? TimeZone.current.identifier) }
    var term: Term? { terms.first { $0.id == currentTermId } }
    var activeCourses: [Course] { courses.filter { !$0.archived && !$0.hidden } }
    var serverURL: URL { api.baseURL }

    // MARK: Session

    func launch() async {
        guard phase == .launching else { return }
        if let server = DebugLaunch.server { try? api.setServer(server, persist: false) }
        if DebugLaunch.demo, !api.isSignedIn {
            do { try await startDemo(); return } catch { phase = .signedOut; return }
        }
        if let account = DebugLaunch.account, !api.isSignedIn {
            do { try await signIn(email: account.email, password: account.password); return } catch { phase = .signedOut; return }
        }
        guard api.isSignedIn else { phase = .signedOut; return }
        do {
            try await loadShared()
        } catch {
            // Offline at launch: open with the saved pages; a 401 has already signed us out.
        }
        needsSetup = settings.map { $0.onboardedAt == nil && !$0.user.isDemo } ?? false
        phase = api.isSignedIn ? .signedIn : .signedOut
        guard phase == .signedIn, !needsSetup else { return }
        await Reminders.shared.refresh(self)
        await warmCache()
    }

    func signIn(email: String, password: String) async throws {
        let _: OK = try await api.post("/api/auth/login", ["email": email, "password": password])
        try await didSignIn()
    }

    /// Opens setup as soon as the account exists; the rest loads while the student reads step 1.
    func signUp(email: String, password: String, name: String?, code: String? = nil) async throws -> Bool {
        struct Response: Decodable { let verificationRequired: Bool? }
        var body: [String: Any?] = ["email": email, "password": password, "timezone": TimeZone.current.identifier]
        if let name, !name.isEmpty { body["name"] = name }
        body["supportsEmailCode"] = true
        if let code { body["code"] = code }
        let result: Response = try await api.post("/api/auth/signup", body)
        if result.verificationRequired == true { return false }
        guard api.isSignedIn else { throw APIError(status: 0, message: "Couldn’t sign you in. Try again.") }
        needsSetup = true
        phase = .signedIn
        Task { try? await loadShared() }
        return true
    }

    /// Setup finished or skipped: the workspace opens, and reminders start.
    func finishSetup() async {
        let _: Settings? = try? await api.patch("/api/settings", ["onboarded": true])
        needsSetup = false
        await changed()
        await warmCache()
    }

    /// Saves settings and refreshes everything that depends on them (school, term, reminders).
    @discardableResult
    func saveSettings(_ patch: [String: Any?]) async throws -> Settings {
        let s: Settings = try await api.patch("/api/settings", patch)
        settings = s
        currentTermId = s.currentTermId
        await changed()
        return s
    }

    /// The server signs out every session when the password changes, so this one signs straight back in.
    func changePassword(current: String, next: String) async throws {
        guard let email = me?.email else { return }
        let _: OK = try await api.post("/api/auth/password", ["current": current, "next": next])
        do {
            let _: OK = try await api.post("/api/auth/login", ["email": email, "password": next])
        } catch {
            endSession()
            throw APIError(status: 0, message: "Password changed. Sign in again with your new password.")
        }
    }

    /// Everything in the account, as pretty-printed JSON, for Settings › Export your data.
    func exportData() async throws -> Data {
        let value: JSONValue = try await api.get("/api/privacy/export", cache: false)
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        return try encoder.encode(value)
    }

    func startDemo() async throws {
        let _: OK = try await api.post("/api/demo")
        try await didSignIn()
    }

    /// Keeps the open-task list (Upcoming, Tasks) saved for offline use even before those tabs are opened.
    private func warmCache() async {
        let _: [TaskItem]? = try? await api.get("/api/tasks?status=open&sort=due_asc")
    }

    func didSignIn() async throws {
        guard api.isSignedIn else { throw APIError(status: 0, message: "Couldn’t sign you in. Try again.") }
        try await loadShared(openAfterAuthentication: true)
        guard phase == .signedIn, !needsSetup else { return }
        await Reminders.shared.refresh(self)
        await warmCache()
        #if DEBUG
        if SelfTest.enabled { await SelfTest.run(self) }
        #endif
    }

    func signOut() async {
        let _: OK? = try? await api.post("/api/auth/logout")
        endSession()
    }

    /// Deletes the account and everything in it on the server (App Store 5.1.1(v)).
    func deleteAccount() async throws {
        let _: OK = try await api.delete("/api/account")
        endSession()
    }

    private func endSession() {
        api.signOutLocally()
        resetAccount()
    }

    private func resetAccount() {
        currentTermId = nil
        lastLoaded = .distantPast
        me = nil; courses = []; terms = []; presets = []; summary = nil; settings = nil
        school = nil; schoolPresets = []; typicalTerms = []; needsSetup = false
        openTaskId = nil; toast = nil; doneOverrides = [:]; offline = false; chatOpen = false
        Tour.shared.reset()
        Reminders.shared.clear()
        phase = .signedOut
    }

    /// The message for an error, and sign-out when the session is gone (expired, revoked, demo over).
    func handle(_ error: Error) -> String {
        if let e = error as? APIError, e.isUnauthenticated {
            return "Please sign in again."
        }
        return error.localizedDescription
    }

    // MARK: Shared data

    func loadShared(openAfterAuthentication: Bool = false) async throws {
        let version = api.sessionVersion
        async let me: AppUser = api.get("/api/auth/me")
        async let courses: [Course] = api.get("/api/courses")
        async let terms: TermList = api.get("/api/terms")
        async let settings: Settings = api.get("/api/settings")
        async let summary: Summary = api.get("/api/summary")
        let user = try await me
        let preferences = try? await settings
        guard version == api.sessionVersion else { throw CancellationError() }
        self.me = user
        if let preferences { self.settings = preferences; currentTermId = preferences.currentTermId }
        if openAfterAuthentication {
            needsSetup = preferences.map { $0.onboardedAt == nil && !$0.user.isDemo } ?? false
            phase = .signedIn
        }
        let (courseList, termList, counts) = await (try? courses, try? terms, try? summary)
        guard version == api.sessionVersion else { throw CancellationError() }
        if let courseList { self.courses = courseList }
        if let termList {
            self.terms = termList.terms
            self.presets = termList.presets ?? []
            self.school = termList.school
            self.schoolPresets = termList.schoolPresets ?? []
            self.typicalTerms = termList.typical ?? []
        }
        if let counts { self.summary = counts }
        lastLoaded = Date()
    }

    func refreshSummary() async {
        let version = api.sessionVersion
        if let s: Summary = try? await api.get("/api/summary"), version == api.sessionVersion { summary = s }
    }

    /// After any edit: reload shared data, reschedule reminders and tell pages to reload.
    func changed() async {
        revision += 1
        try? await loadShared()
        await Reminders.shared.refresh(self)
    }

    /// Back in the foreground: catch up on what changed on the web or in a sync, at most every 30 s.
    func becameActive() async {
        guard phase == .signedIn, Date().timeIntervalSince(lastLoaded) > 30 else { return }
        await changed()
    }

    // MARK: Task actions (the web's useTaskActions)

    func isDone(_ t: TaskItem) -> Bool { doneOverrides[t.id] ?? t.isComplete }

    func setDone(_ t: TaskItem, _ done: Bool) async {
        // Show it at once; the server catches up.
        doneOverrides[t.id] = done
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        do {
            let _: OK = try await api.post("/api/tasks/bulk", ["ids": [t.id], "action": done ? "done" : "open"])
            show(done ? "“\(t.title)” done" : "“\(t.title)” reopened") { [weak self] in
                guard let self else { return }
                self.doneOverrides[t.id] = !done
                await self.undo { let _: OK = try await self.api.post("/api/tasks/bulk", ["ids": [t.id], "action": done ? "open" : "done"]) }
                self.doneOverrides[t.id] = nil
            }
            await changed()
            doneOverrides[t.id] = nil
        } catch {
            doneOverrides[t.id] = nil
            show(handle(error))
        }
    }

    @discardableResult
    func delete(_ t: TaskItem) async -> Bool {
        do {
            let _: OK = try await api.post("/api/tasks/bulk", ["ids": [t.id], "action": "delete"])
            show("Deleted “\(t.title)”") { [weak self] in
                guard let self else { return }
                await self.undo { let _: OK = try await self.api.post("/api/tasks/bulk", ["ids": [t.id], "action": "restore"]) }
            }
            await changed()
            return true
        } catch { show(handle(error)); return false }
    }

    @discardableResult
    func update(_ t: TaskItem, _ patch: [String: Any?], message: String? = nil) async -> Bool {
        do {
            let _: OK = try await api.patch("/api/tasks/\(t.id)", patch)
            if let message { show(message) }
            await changed()
            return true
        } catch { show(handle(error)); return false }
    }

    /// Runs an undo; if the server can't be reached, says so instead of pretending it worked.
    func undo(_ work: () async throws -> Void) async {
        do {
            try await work()
            await changed()
        } catch {
            show("Couldn’t undo: \(handle(error))")
            await changed()
        }
    }

    func show(_ text: String, undo: (() async -> Void)? = nil) {
        toast = Toast(text: text, undo: undo)
    }
}
