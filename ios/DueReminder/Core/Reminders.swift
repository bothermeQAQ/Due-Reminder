import BackgroundTasks
import Foundation
import UserNotifications

/// Reminders on this iPhone: local notifications scheduled from the same reminder settings the server
/// uses (task → course → account default), so they arrive with the app closed and without Apple push
/// credentials. They are rebuilt whenever tasks change, when the app opens, and in background refresh.
@MainActor
final class Reminders: NSObject, UNUserNotificationCenterDelegate {
    static let shared = Reminders()
    nonisolated static let refreshTaskId = "app.duereminder.ios.refresh"
    nonisolated static let category = "dr.reminder"
    nonisolated static let doneAction = "dr.done"
    private static let prefix = "dr."
    /// iOS keeps at most 64 pending notifications per app; leave room for others.
    private static let limit = 60

    private var generation = 0
    private var running = false
    private var again = false

    var enabled: Bool {
        get { UserDefaults.standard.object(forKey: "localReminders") as? Bool ?? true }
        set { UserDefaults.standard.set(newValue, forKey: "localReminders") }
    }

    func authorizationStatus() async -> UNAuthorizationStatus {
        await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
    }

    @discardableResult
    func requestPermission() async -> Bool {
        (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])) ?? false
    }

    nonisolated static func registerCategories() {
        let done = UNNotificationAction(identifier: doneAction, title: "Mark done", options: [.foreground], icon: UNNotificationActionIcon(systemImageName: "checkmark.circle"))
        UNUserNotificationCenter.current().setNotificationCategories([UNNotificationCategory(identifier: category, actions: [done], intentIdentifiers: [])])
    }

    func clear() {
        generation += 1
        let center = UNUserNotificationCenter.current()
        center.removeAllPendingNotificationRequests()
        center.removeAllDeliveredNotifications()
    }

    struct Planned { let fire: Date; let task: TaskItem; let offset: Int }

    /// Which reminders to schedule: task offsets, else the course's, else the account default; muted
    /// courses and finished tasks never remind. The soonest ones win the 60 slots.
    static func plan(_ tasks: [TaskItem], courses: [Course], defaults: [Int], now: Date = Date()) -> [Planned] {
        let byId = Dictionary(courses.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        var planned: [Planned] = []
        for t in tasks where t.isOpen {
            guard let at = t.eventTime, at > now else { continue }
            let course = t.course.flatMap { byId[$0.id] }
            if course?.muted == true || course?.hidden == true || course?.archived == true || t.course?.archived == true { continue }
            for o in Set(t.reminderOffsets ?? course?.reminderOffsets ?? defaults) where o > 0 {
                let fire = at.addingTimeInterval(TimeInterval(-o * 60))
                if fire > now { planned.append(Planned(fire: fire, task: t, offset: o)) }
            }
        }
        return Array(planned.sorted { $0.fire < $1.fire }.prefix(limit))
    }

    /// "Due in 1 hour · Wed Dec 2, 11:59 PM · STAT 202".
    static func content(_ p: Planned, clock: Clock, now: Date = Date()) -> UNMutableNotificationContent {
        let content = UNMutableNotificationContent()
        content.title = p.task.title
        let when = clock.full(p.task.eventDate(in: clock) ?? p.task.eventTime!, allDay: p.task.allDay, now: now)
        // A date-only task has no exact time to count down to.
        let summary: String
        if p.task.allDay {
            summary = p.task.isScheduled
                ? String(localized: "Starts \(when) (time not specified)")
                : String(localized: "Due \(when) (time not specified)")
        } else {
            summary = "\(p.task.isScheduled ? "Starts" : "Due") in \(Relative.offset(p.offset)) · \(when)"
        }
        content.body = [summary, p.task.course?.code].compactMap { $0 }.joined(separator: " · ")
        content.sound = .default
        content.threadIdentifier = p.task.id
        content.categoryIdentifier = p.task.isScheduled ? "" : category
        content.userInfo = ["taskId": p.task.id]
        return content
    }

    /// Rebuild every reminder from the current open tasks. Calls never overlap: one that arrives while
    /// another runs makes it run once more, so the last word always reflects the newest tasks.
    func refresh(_ model: AppModel) async {
        if running { again = true; return }
        running = true
        defer { running = false }
        repeat {
            again = false
            await rebuild(model)
        } while again
    }

    private func rebuild(_ model: AppModel) async {
        guard model.api.isSignedIn else { return }
        guard enabled else { clear(); return }
        let version = generation
        let status = await authorizationStatus()
        guard status == .authorized || status == .provisional || status == .ephemeral else { return }
        guard let tasks: [TaskItem] = try? await model.api.get("/api/tasks?status=open&sort=due_asc"), !model.offline else { return }
        guard let defaults = model.settings?.reminderOffsets else { return }
        let planned = Self.plan(tasks, courses: model.courses, defaults: defaults)
        let center = UNUserNotificationCenter.current()
        let pending = await center.pendingNotificationRequests()
        guard version == generation, enabled, model.api.isSignedIn else { return }
        let existing = Dictionary(uniqueKeysWithValues: pending.map { ($0.identifier, $0) })
        let ids = Set(planned.map { "\(Self.prefix)\($0.task.id).\($0.offset)" })
        let obsolete = existing.keys.filter { $0.hasPrefix(Self.prefix) && !ids.contains($0) }
        center.removePendingNotificationRequests(withIdentifiers: obsolete)
        for p in planned {
            guard version == generation, enabled, model.api.isSignedIn else { return }
            let id = "\(Self.prefix)\(p.task.id).\(p.offset)"
            let content = Self.content(p, clock: model.clock)
            let previous = existing[id]?.content
            if previous?.userInfo["fire"] as? Double == p.fire.timeIntervalSince1970,
               previous?.title == content.title, previous?.body == content.body,
               previous?.categoryIdentifier == content.categoryIdentifier { continue }
            let interval = p.fire.timeIntervalSinceNow
            guard interval > 0 else { continue }
            content.userInfo["fire"] = p.fire.timeIntervalSince1970
            let trigger = UNTimeIntervalNotificationTrigger(timeInterval: max(1, interval), repeats: false)
            try? await center.add(UNNotificationRequest(identifier: id, content: content, trigger: trigger))
            if version != generation || !enabled || !model.api.isSignedIn {
                center.removePendingNotificationRequests(withIdentifiers: [id])
                center.removeDeliveredNotifications(withIdentifiers: [id])
                return
            }
        }
        // Reminders already on screen for tasks that are done now are taken away.
        let open = Set(tasks.filter(\.isOpen).map(\.id))
        let stale = await center.deliveredNotifications().filter { n in
            guard n.request.identifier.hasPrefix(Self.prefix), let id = n.request.content.userInfo["taskId"] as? String else { return false }
            return !open.contains(id)
        }
        guard version == generation else { return }
        center.removeDeliveredNotifications(withIdentifiers: stale.map(\.request.identifier))
        scheduleBackgroundRefresh()
    }

    // MARK: Background refresh — keeps reminders current when deadlines move while the app is closed.

    nonisolated static func registerBackgroundRefresh() {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: refreshTaskId, using: nil) { task in
            Task { @MainActor in
                let work = Task { @MainActor in
                    let model = AppModel.shared
                    guard model.api.isSignedIn else { return }
                    // The app may have been launched just for this: load the account's settings first.
                    if model.settings == nil { try? await model.loadShared() }
                    await Reminders.shared.refresh(model)
                }
                task.expirationHandler = { work.cancel() }
                await work.value
                Reminders.shared.scheduleBackgroundRefresh()
                task.setTaskCompleted(success: !work.isCancelled)
            }
        }
    }

    func scheduleBackgroundRefresh() {
        let req = BGAppRefreshTaskRequest(identifier: Self.refreshTaskId)
        req.earliestBeginDate = Date(timeIntervalSinceNow: 60 * 60)
        try? BGTaskScheduler.shared.submit(req)
    }

    // MARK: UNUserNotificationCenterDelegate

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner, .list, .sound]
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        guard let id = response.notification.request.content.userInfo["taskId"] as? String else { return }
        switch response.actionIdentifier {
        case Reminders.doneAction:
            // Marked done from the notification without opening the app. Awaited, so iOS keeps the
            // app running until the server has it.
            await Reminders.markDone(id)
        case UNNotificationDefaultActionIdentifier:
            // Works on a cold launch too: the tab view opens it once it appears.
            await MainActor.run { AppModel.shared.openTaskId = id }
        default:
            break
        }
    }

    static func markDone(_ id: String) async {
        let model = AppModel.shared
        guard model.api.isSignedIn else { return }
        do {
            let _: OK = try await model.api.post("/api/tasks/bulk", ["ids": [id], "action": "done"])
            if model.settings == nil { try? await model.loadShared() }
            await model.changed()
        } catch {
            model.show("Couldn’t mark this task done. " + model.handle(error))
        }
    }
}
