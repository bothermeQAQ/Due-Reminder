import Foundation
#if DEBUG
import UIKit
#endif

/// Development-only launch settings, for screenshots and checks from the command line:
///   SIMCTL_CHILD_DR_SERVER=http://127.0.0.1:3100 SIMCTL_CHILD_DR_DEMO=1 SIMCTL_CHILD_DR_TAB=calendar \
///   xcrun simctl launch booted app.duereminder.ios
/// DR_EMAIL and DR_PASSWORD sign in to a local test account instead of the sample workspace.
/// DR_PAGE opens a page from More (review, sources, notifications, chats, chat:<id>, settings); DR_TASK=first opens the
/// first task on Today. Release builds ignore all of them.
enum DebugLaunch {
    #if DEBUG
    private static let env = ProcessInfo.processInfo.environment
    static var server: String? { env["DR_SERVER"] }
    static var demo: Bool { env["DR_DEMO"] == "1" }
    /// Only for a server on this computer, so a real password never goes on a command line.
    static var account: (email: String, password: String)? {
        guard let email = env["DR_EMAIL"], let password = env["DR_PASSWORD"], let server, ["127.0.0.1", "localhost"].contains(URL(string: server)?.host() ?? "") else { return nil }
        return (email, password)
    }
    static var tab: String? { env["DR_TAB"] }
    static var page: String? { env["DR_PAGE"] }
    /// Seconds the first-run tour takes to load, so a UI test can act before it shows, as on a slow connection.
    static var tourDelay: Double? { env["DR_TOUR_DELAY"].flatMap(Double.init) }
    static var openFirstTask: Bool { env["DR_TASK"] == "first" }
    #else
    static let server: String? = nil
    static let demo = false
    static let account: (email: String, password: String)? = nil
    static let tab: String? = nil
    static let page: String? = nil
    static let openFirstTask = false
    #endif
}

#if DEBUG
/// DR_SELFTEST=1: after signing in, run the app's own actions against the server and print the results
/// (`xcrun simctl launch --console …`). Uses the same model calls as the buttons; only the taps are skipped.
@MainActor
enum SelfTest {
    static var enabled: Bool { ProcessInfo.processInfo.environment["DR_SELFTEST"] == "1" }

    static func run(_ model: AppModel) async {
        var failed = 0
        func check(_ name: String, _ ok: Bool, _ detail: String = "") {
            if !ok { failed += 1 }
            print("[selftest] \(ok ? "PASS" : "FAIL") \(name)\(detail.isEmpty ? "" : " — \(detail)")")
        }
        let api = model.api
        do {
            let parsed: QuickAddResult = try await api.post("/api/tasks/parse", ["text": "Lab 9 DATA 101 Friday 5pm"])
            let course = model.courses.first { $0.id == parsed.courseId }
            check("quick add understands the line", parsed.title == "Lab 9" && course?.code == "DATA 101" && parsed.dueAt != nil, "\(parsed.title) · \(course?.code ?? "-") · \(parsed.dueAt ?? "no date")")

            let created: Created = try await api.post("/api/tasks", QuickAddSheet.createBody(parsed, defaultCourseId: nil))
            var detail: TaskDetail = try await api.get("/api/tasks/\(created.id)")
            check("created task opens in details", detail.task.title == "Lab 9" && detail.task.dueAt != nil, "sources: \(detail.sources.map(\.sourceType))")

            await model.copyForAI(.task(detail.task.id), from: [detail.task])
            let copiedTask = UIPasteboard.general.string ?? ""
            check("copy one task for AI", model.toast?.text == "Copied 1 task" && copiedTask.contains("\"[DATA 101] Lab 9\" | Due: ") && !copiedTask.contains(detail.task.id), copiedTask.components(separatedBy: "\n").last ?? "")
            await model.copyForAI(.open)
            let copiedOpen = UIPasteboard.general.string ?? ""
            check("copy all open tasks for AI", copiedOpen.hasPrefix("Please add the following academic deadlines and exams to my schedule.") && copiedOpen.contains("Lab 9") && model.toast?.text.hasPrefix("Copied ") == true, model.toast?.text ?? "no toast")

            let previous = model.copyRequestID
            let earlier = Task { await model.copyForAI(.open) }
            for _ in 0..<100 {
                if model.copyRequestID != previous { break }
                await Task.yield()
            }
            var edited = detail.task
            edited.title = "Lab 10 student@example.edu"
            await model.copyForAI(.task(edited.id), from: [edited])
            await earlier.value
            let latest = UIPasteboard.general.string ?? ""
            check("latest copy wins and hides an email in the title", latest.contains("Lab 10 [redacted]") && !latest.contains("student@example.edu") && model.toast?.text == "Copied 1 task")

            await model.setDone(detail.task, true)
            detail = try await api.get("/api/tasks/\(created.id)")
            check("mark done", detail.task.isComplete)
            if let undo = model.toast?.undo { await undo() }
            detail = try await api.get("/api/tasks/\(created.id)")
            check("undo mark done", !detail.task.isComplete)

            let clock = model.clock
            let newDue = clock.cal.date(bySettingHour: 23, minute: 59, second: 0, of: clock.add(days: 9, to: Date()))!
            await model.update(detail.task, ["dueAt": ISO.string(newDue), "allDay": true])
            detail = try await api.get("/api/tasks/\(created.id)")
            check("change the date without a time", ISO.date(detail.task.dueAt) == newDue && detail.task.allDay && detail.changes.contains { $0.field == "due_at" }, clock.full(newDue, allDay: true))

            let dateOnly = Reminders.Planned(fire: newDue.addingTimeInterval(-3600), task: detail.task, offset: 60)
            let dateBody = Reminders.content(dateOnly, clock: clock).body
            check("date-only reminder omits the countdown", dateBody.hasPrefix("Due \(clock.full(newDue, allDay: true)) (time not specified)"), dateBody)

            await model.delete(detail.task)
            let open1: [TaskItem] = try await api.get("/api/tasks?status=open&sort=due_asc")
            check("delete", !open1.contains { $0.id == created.id })
            if let undo = model.toast?.undo { await undo() }
            let open2: [TaskItem] = try await api.get("/api/tasks?status=open&sort=due_asc")
            check("undo delete", open2.contains { $0.id == created.id })

            let planned = Reminders.plan(open2, courses: model.courses, defaults: model.settings?.reminderOffsets ?? [])
            let sample = planned.first.map { Reminders.content($0, clock: clock).body } ?? "-"
            check("reminders planned for open tasks", !planned.isEmpty && planned.allSatisfy { $0.fire > Date() && $0.task.isOpen }, "\(planned.count) · first: \(sample)")

            let notes: NotificationList = try await api.get("/api/notifications")
            check("notifications load", true, "\(notes.items.count) items, \(notes.unread) unread")

            let batches: [ImportBatch] = try await api.get("/api/imports?status=pending_review")
            if let b = batches.first {
                let full: ImportBatch = try await api.get("/api/imports/\(b.id)")
                if let item = full.items?.first {
                    let _: OK = try await api.patch("/api/imports/\(b.id)/items/\(item.id)", ["decision": "rejected"])
                    let after: ImportBatch = try await api.get("/api/imports/\(b.id)")
                    check("review: exclude an item", after.items?.first { $0.id == item.id }?.decision == "rejected", "\(full.items?.count ?? 0) items")
                    let _: OK = try await api.patch("/api/imports/\(b.id)/items/\(item.id)", ["decision": item.decision])
                }
            } else {
                check("review batch loads", false, "no pending batch")
            }

            let catalog: [CatalogEntry] = try await api.get("/api/integrations")
            check("sources load", !catalog.isEmpty, catalog.map(\.kind).joined(separator: ","))

            let s: Settings = try await api.patch("/api/settings", ["reminderOffsets": model.settings?.reminderOffsets ?? [1440]])
            check("settings save", s.reminderOffsets == (model.settings?.reminderOffsets ?? [1440]))

            await model.delete(detail.task)
            model.toast = nil

            // Reminder text, and "Mark done" from a notification.
            if let p = planned.first(where: { !$0.task.allDay }) {
                let body = Reminders.content(p, clock: clock).body
                check("reminder wording", body.hasPrefix("Due in ") || body.hasPrefix("Starts in "), body)
            }
            let quick: Created = try await api.post("/api/tasks", ["title": "Notification check", "type": "assignment", "dueAt": ISO.string(Date().addingTimeInterval(86_400 * 3)), "allDay": false, "dateStatus": "confirmed"])
            await Reminders.markDone(quick.id)
            let marked: TaskDetail = try await api.get("/api/tasks/\(quick.id)")
            check("mark done from a notification", marked.task.isComplete)
            await model.copyForAI(.task(quick.id), from: [marked.task])
            check("a done task isn't copied for AI", model.toast?.text == "Nothing to copy")
            let _: OK = try await api.post("/api/tasks/bulk", ["ids": [quick.id], "action": "delete"])

            let terms: TermList = try await api.get("/api/terms")
            check("terms and school presets load", terms.presets != nil, "\(terms.terms.count) terms, \(terms.presets?.count ?? 0) presets")

            do {
                let _: OK = try await api.post("/api/auth/forgot", ["email": "nobody@example.edu"])
                check("forgot password answers", true, "sent (or no such account)")
            } catch {
                check("forgot password explains itself", !error.localizedDescription.isEmpty, error.localizedDescription)
            }

            if ProcessInfo.processInfo.environment["DR_SELFTEST_DELETE"] == "1" {
                try await model.deleteAccount()
                check("delete account signs out", model.phase == .signedOut && !api.isSignedIn)
                do {
                    let _: AppUser = try await api.get("/api/auth/me")
                    check("deleted account is gone", false)
                } catch { check("deleted account is gone", (error as? APIError)?.status == 401 || !api.isSignedIn) }
            }
        } catch {
            check("no request failed", false, error.localizedDescription)
        }
        print("[selftest] DONE \(failed == 0 ? "all passed" : "\(failed) failed")")
    }
}
#endif
