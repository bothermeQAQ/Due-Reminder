import Foundation

// A port of src/lib/task-rules.ts and src/lib/tasks.ts. Dates are shown in the account's time zone,
// like the web app, so a phone set to another zone shows the same days.

enum ISO {
    private static let frac: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()
    private static let plain: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime]
        return f
    }()

    static func date(_ s: String?) -> Date? {
        guard let s else { return nil }
        return frac.date(from: s) ?? plain.date(from: s)
    }

    static func string(_ d: Date) -> String { frac.string(from: d) }
}

/// Formatting in one time zone.
struct Clock {
    let tz: TimeZone
    let cal: Calendar

    init(_ tz: TimeZone) {
        self.tz = tz
        var c = Calendar(identifier: .gregorian)
        c.timeZone = tz
        c.firstWeekday = 2 // weeks start on Monday, as on the web
        c.locale = Locale(identifier: "en_US_POSIX")
        cal = c
    }

    init(_ identifier: String) { self.init(TimeZone(identifier: identifier) ?? .current) }

    func format(_ d: Date, _ pattern: String) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = tz
        f.dateFormat = pattern
        return f.string(from: d)
    }

    func startOfDay(_ d: Date) -> Date { cal.startOfDay(for: d) }
    func days(from a: Date, to b: Date) -> Int { cal.dateComponents([.day], from: startOfDay(a), to: startOfDay(b)).day ?? 0 }
    func isSameDay(_ a: Date, _ b: Date) -> Bool { cal.isDate(a, inSameDayAs: b) }
    func dayKey(_ d: Date) -> String { format(d, "yyyy-MM-dd") }
    func add(days n: Int, to d: Date) -> Date { cal.date(byAdding: .day, value: n, to: d)! }
    func startOfWeek(_ d: Date) -> Date { cal.dateInterval(of: .weekOfYear, for: d)?.start ?? startOfDay(d) }
    func startOfMonth(_ d: Date) -> Date { cal.dateInterval(of: .month, for: d)?.start ?? startOfDay(d) }

    /// "yyyy-MM-dd" (a term date) as midnight in this zone.
    func day(_ isoDate: String?) -> Date? {
        guard let isoDate, isoDate.count >= 10 else { return nil }
        let parts = isoDate.prefix(10).split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        return cal.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2]))
    }

    /// Short time: "11:59 PM", or "5 PM" on the hour when `compact`.
    func time(_ d: Date, compact: Bool = false) -> String {
        compact && cal.component(.minute, from: d) == 0 ? format(d, "h a") : format(d, "h:mm a")
    }

    /// "Fri Dec 4, 5:00 PM" (adds the year when it isn't this year).
    func full(_ d: Date, allDay: Bool = false, now: Date = Date()) -> String {
        let year = cal.component(.year, from: d) != cal.component(.year, from: now) ? ", yyyy" : ""
        return allDay ? format(d, "EEE MMM d\(year)") : format(d, "EEE MMM d\(year), h:mm a")
    }

    /// A deadline value: a date with no time is named by its day in `zone` (the task's), never by the
    /// end-of-day time it is stored at; a stated time is shown here.
    func deadline(_ d: Date, allDay: Bool, zone: String?, now: Date = Date()) -> String {
        guard allDay else { return full(d, now: now) }
        return (zone.flatMap { TimeZone(identifier: $0) }.map { Clock($0) } ?? self).full(d, allDay: true, now: now)
    }
}

extension TaskItem {
    static let examTypes: Set<String> = ["exam", "midterm", "final"]

    var isSubmitted: Bool { ["submitted", "graded", "excused"].contains(submissionStatus) }
    var isComplete: Bool { status == "done" || isSubmitted }
    var isExamLike: Bool { Self.examTypes.contains(type) || (type == "quiz" && startAt != nil) }
    /// A lecture, meeting or other calendar event: it happens at a time and nothing is due. Stored with
    /// its start as both startAt and dueAt (src/lib/task-rules.ts isEvent).
    var isEvent: Bool {
        guard !isExamLike, dateStatus != "week_only", let start = ISO.date(startAt) else { return false }
        return start == ISO.date(dueAt)
    }
    /// Exams and events: they start, they aren't due, and they are never overdue.
    var isScheduled: Bool { isExamLike || isEvent }
    /// What a calendar event is called: from its own title or type, and "Event" when neither says.
    var eventLabel: String {
        if title.range(of: #"\blectures?\b"#, options: [.regularExpression, .caseInsensitive]) != nil { return "Lecture" }
        if title.range(of: #"\bmeetings?\b"#, options: [.regularExpression, .caseInsensitive]) != nil { return "Meeting" }
        return ["lab": "Lab", "discussion": "Discussion", "presentation": "Presentation"][type] ?? "Event"
    }
    var isActive: Bool { lifecycle == "active" }
    var isOpen: Bool { isActive && !isComplete }

    /// The moment that matters: exam start for exams, due time for everything else. A week the
    /// source gives instead of a day ("Finals week") has none: its start is not the exam's.
    var eventISO: String? { dateStatus == "week_only" ? nil : isExamLike ? (startAt ?? dueAt) : dueAt }
    var eventTime: Date? { ISO.date(eventISO) }

    func isOverdue(_ now: Date = Date()) -> Bool {
        guard isActive, !isComplete, !isScheduled, let due = ISO.date(dueAt), due < now else { return false }
        if let late = ISO.date(lateDueAt), late > now { return true }
        return now.timeIntervalSince(due) <= 14 * 86_400
    }

    /// The range the source gives instead of a day ("Week 5"): when it ends. Not a deadline.
    var windowEnd: Date? { (dateStatus == "week_only" || !isExamLike) && dueAt == nil && startAt != nil ? ISO.date(endAt) : nil }
    /// Where that range starts, for placing it in its week.
    var windowStart: Date? { windowEnd != nil ? ISO.date(startAt) : nil }

    /// Past due, not complete, but too old to be actionable; or a week or range that has ended.
    func isStalePast(_ now: Date = Date()) -> Bool {
        guard isActive, !isComplete, let at = eventTime ?? windowEnd else { return false }
        return at < now && !isOverdue(now)
    }

    /// Date-only items keep the calendar day they were given, even when the account's zone differs.
    func eventDate(in clock: Clock) -> Date? {
        guard let iso = eventISO, let d = ISO.date(iso) else { return nil }
        return ownDay(d, allDay: allDay, in: clock)
    }

    /// The late deadline; a date-only one keeps its calendar day, like `eventDate`.
    func lateDate(in clock: Clock) -> Date? {
        guard let d = ISO.date(lateDueAt) else { return nil }
        return ownDay(d, allDay: lateAllDay == true, in: clock)
    }

    func windowRange(in clock: Clock) -> ClosedRange<Date>? {
        guard let start = windowStart, let end = windowEnd else { return nil }
        let first = ownDay(start, allDay: true, in: clock)
        let last = ownDay(end, allDay: true, in: clock)
        return first <= last ? first...last : nil
    }

    private func ownDay(_ d: Date, allDay: Bool, in clock: Clock) -> Date {
        if allDay, timezone != clock.tz.identifier, let own = TimeZone(identifier: timezone) {
            var ownCal = Calendar(identifier: .gregorian)
            ownCal.timeZone = own
            let comps = ownCal.dateComponents([.year, .month, .day, .hour, .minute], from: d)
            return clock.cal.date(from: comps) ?? d
        }
        return d
    }
}

enum Tone { case overdue, soon, exam, normal, done, past, inactive }

extension TaskItem {
    func tone(_ now: Date = Date()) -> Tone {
        if !isActive { return .inactive }
        if isComplete { return .done }
        if isOverdue(now) { return .overdue }
        if isStalePast(now) { return .past }
        if isExamLike { return .exam }
        if let at = eventTime, at.timeIntervalSince(now) < 48 * 3600 { return .soon }
        return .normal
    }

    /// "Today" / "Tomorrow" / "Friday" / "Dec 12", and "11:59 PM" or an exam's "10–11:20 AM".
    func dueParts(_ clock: Clock, now: Date = Date()) -> (day: String, time: String) {
        guard let d = eventDate(in: clock) else {
            if let window = windowRange(in: clock) {
                let (s, e) = (window.lowerBound, window.upperBound)
                return (dateText ?? "\(clock.format(s, "MMM d")) – \(clock.format(e, "MMM d"))", "")
            }
            return (dateText ?? "No date", "")
        }
        let day = Self.dayName(d, clock: clock, now: now)
        if allDay { return (day, "") }
        if isScheduled, let e = ISO.date(endAt) {
            let sameHalf = clock.format(d, "a") == clock.format(e, "a")
            let start = sameHalf ? clock.format(d, clock.cal.component(.minute, from: d) == 0 ? "h" : "h:mm") : clock.time(d, compact: true)
            return (day, "\(start)–\(clock.time(e, compact: true))")
        }
        return (day, clock.time(d))
    }

    static func dayName(_ d: Date, clock: Clock, now: Date) -> String {
        let n = clock.days(from: now, to: d)
        switch n {
        case 0: return "Today"
        case 1: return "Tomorrow"
        case -1: return "Yesterday"
        case 2..<7: return clock.format(d, "EEEE")
        default:
            let sameYear = clock.cal.component(.year, from: d) == clock.cal.component(.year, from: now)
            return clock.format(d, sameYear ? "EEE MMM d" : "MMM d, yyyy")
        }
    }

    enum NoteTone { case danger, warn, exam, plain }

    /// One exception note, or nil: "Overdue", "Late until Sun 11:59 PM", "Moved from Fri Dec 4".
    func exceptionNote(_ clock: Clock, now: Date = Date()) -> (text: String, tone: NoteTone)? {
        if lifecycle == "cancelled" { return ("Cancelled", .plain) }
        if lifecycle == "removed_at_source" { return ("Removed at the source", .plain) }
        if pendingConflicts > 0 { return ("Sources disagree", .warn) }
        if !isComplete, isOverdue(now), eventTime != nil {
            if let late = ISO.date(lateDueAt), late > now { return ("Late until \(clock.format(lateDate(in: clock) ?? late, lateAllDay == true ? "EEE" : "EEE h:mm a"))", .danger) }
            return ("Overdue", .danger)
        }
        if let rc = recentChange, rc.field == "due_at", let from = ISO.date(rc.from) {
            return ("Moved from \(clock.format(ownDay(from, allDay: rc.fromAllDay == true, in: clock), "EEE MMM d"))", .warn)
        }
        if !isComplete, let late = lateDate(in: clock), let at = eventTime, at > now { return ("Late OK until \(clock.format(late, "EEE MMM d"))", .plain) }
        if dateStatus == "week_only" { return ("Day not announced", .plain) }
        if dateStatus == "derived" { return ("Date inferred", .plain) }
        return nil
    }
}

// MARK: - Grouping

struct TaskGroup: Identifiable {
    enum GroupTone { case danger, exam, warn }
    let id: String
    var label: String
    var sub: String?
    var tone: GroupTone?
    var items: [TaskItem]
    var collapsed = false
    var emptyText: String?
    /// Under a week heading, the moment it ends: a week-only task inside it needs no range of its own.
    var weekEnd: Date?
}

private func byTime(_ a: TaskItem, _ b: TaskItem) -> Bool {
    let x = a.eventTime?.timeIntervalSince1970 ?? .infinity
    let y = b.eventTime?.timeIntervalSince1970 ?? .infinity
    return x == y ? a.title < b.title : x < y
}

struct TermWeeks {
    var week1Start: Date?
    var finalsStart: Date?
    var finalsEnd: Date?

    init(_ term: Term?, clock: Clock) {
        week1Start = clock.day(term?.week1Start)
        finalsStart = clock.day(term?.finalsStart)
        finalsEnd = clock.day(term?.finalsEnd)
    }

    func inFinals(_ d: Date, clock: Clock) -> Bool {
        guard let s = finalsStart, let e = finalsEnd else { return false }
        return d >= s && d < clock.add(days: 1, to: e)
    }

    /// "Week 10", "Finals week", or nil outside the term.
    func label(for d: Date, clock: Clock) -> String? {
        if inFinals(d, clock: clock) { return "Finals week" }
        guard let w1 = week1Start else { return nil }
        let n = Int(floor(Double(clock.days(from: w1, to: d)) / 7)) + 1
        return (0...11).contains(n) ? "Week \(n)" : nil
    }
}

enum Grouping {
    /// By day: "Today", "Tomorrow", "Friday · Nov 27".
    static func byDay(_ list: [TaskItem], clock: Clock, now: Date = Date()) -> [TaskGroup] {
        var order: [String] = []
        var map: [String: (Date, [TaskItem])] = [:]
        var nodate: [TaskItem] = []
        for t in list.sorted(by: byTime) {
            guard let d = t.eventDate(in: clock) else { nodate.append(t); continue }
            let k = clock.dayKey(d)
            if map[k] == nil { order.append(k); map[k] = (clock.startOfDay(d), []) }
            map[k]!.1.append(t)
        }
        var groups = order.map { k -> TaskGroup in
            let (d, items) = map[k]!
            let n = clock.days(from: now, to: d)
            let label = n == 0 ? "Today" : n == 1 ? "Tomorrow" : n == -1 ? "Yesterday" : clock.format(d, "EEEE")
            let sameYear = clock.cal.component(.year, from: d) == clock.cal.component(.year, from: now)
            return TaskGroup(id: k, label: label, sub: clock.format(d, sameYear ? "MMM d" : "MMM d, yyyy"), items: items)
        }
        if !nodate.isEmpty { groups.append(TaskGroup(id: "nodate", label: "No date yet", items: nodate)) }
        return groups
    }

    /// By academic week ("Week 10 · this week"), or plain Monday weeks without a term calendar.
    static func byWeek(_ list: [TaskItem], clock: Clock, weeks: TermWeeks, now: Date = Date()) -> [TaskGroup] {
        let today = clock.startOfDay(now)
        var map: [String: (start: Date, finals: Bool, items: [TaskItem])] = [:]
        var nodate: [TaskItem] = []
        for t in list.sorted(by: byTime) {
            // A week the source gives instead of a day goes in that week.
            guard let d = t.eventDate(in: clock) ?? t.windowRange(in: clock)?.lowerBound else { nodate.append(t); continue }
            let finals = weeks.inFinals(d, clock: clock)
            let start: Date
            if finals, let fs = weeks.finalsStart { start = fs }
            else if let w1 = weeks.week1Start { start = clock.add(days: Int(floor(Double(clock.days(from: w1, to: d)) / 7)) * 7, to: w1) }
            else { start = clock.startOfWeek(d) }
            let k = "\(finals ? "F" : "W")\(clock.dayKey(start))"
            map[k, default: (start, finals, [])].items.append(t)
        }
        var groups = map.sorted { $0.value.start < $1.value.start }.map { k, g -> TaskGroup in
            let end = g.finals ? (weeks.finalsEnd ?? clock.add(days: 6, to: g.start)) : clock.add(days: 6, to: g.start)
            let sameMonth = clock.cal.component(.month, from: end) == clock.cal.component(.month, from: g.start)
            let range = "\(clock.format(g.start, "MMM d")) – \(clock.format(end, sameMonth ? "d" : "MMM d"))"
            let academic = g.finals ? "Finals week" : weeks.label(for: g.start, clock: clock)
            let isThis = today >= g.start && today < clock.add(days: 1, to: end)
            let nextWeekStart = clock.add(days: 7, to: clock.startOfWeek(today))
            let label: String
            if let academic { label = isThis ? "\(academic) · this week" : academic }
            else if isThis { label = "This week" }
            else if g.start > today && g.start <= nextWeekStart { label = "Next week" }
            else { label = range }
            return TaskGroup(id: k, label: label, sub: academic != nil || isThis ? range : nil, tone: g.finals ? .exam : nil, items: g.items, weekEnd: clock.add(days: 1, to: end))
        }
        if !nodate.isEmpty { groups.append(TaskGroup(id: "nodate", label: "No date yet", items: nodate, collapsed: true)) }
        return groups
    }

    static func byCourse(_ list: [TaskItem]) -> [TaskGroup] {
        var map: [String: TaskGroup] = [:]
        for t in list.sorted(by: byTime) {
            let k = t.course?.id ?? "none"
            map[k, default: TaskGroup(id: k, label: t.course?.code ?? "No course", sub: t.course?.name, items: [])].items.append(t)
        }
        return map.values.sorted { a, b in a.id == "none" ? false : b.id == "none" ? true : a.label < b.label }
    }

    /// Shown today or later (by the day it's shown on). Undated tasks count too, and a week that hasn't ended.
    static func shownFromToday(_ t: TaskItem, clock: Clock, now: Date = Date()) -> Bool {
        if let end = t.windowRange(in: clock)?.upperBound { return end >= clock.startOfDay(now) }
        guard let d = t.eventDate(in: clock) else { return true }
        return d >= clock.startOfDay(now)
    }
}

/// Labels the web app uses for source kinds (src/lib/format.ts SOURCE_NAMES).
enum SourceNames {
    static let names: [String: String] = [
        "canvas_ics": "Canvas feed", "canvas_api": "Canvas API", "gradescope_import": "Gradescope page", "gradescope_email": "Gradescope email",
        "gmail": "Gmail", "email_file": "Email file", "email_text": "Pasted email", "schedule_table": "Schedule spreadsheet",
        "class_post": "Class announcement", "syllabus_pdf": "Syllabus PDF", "syllabus_text": "Syllabus text", "web": "Website",
        "github": "GitHub", "manual": "Manual", "demo": "Sample",
    ]
    static func name(_ kind: String?) -> String { kind.flatMap { names[$0] } ?? (kind ?? "Unknown") }
}

enum Relative {
    static func ago(_ iso: String?, now: Date = Date()) -> String {
        guard let d = ISO.date(iso) else { return "never" }
        let s = now.timeIntervalSince(d)
        if s < 60 { return "just now" }
        if s < 3600 { return "\(Int(s / 60)) min ago" }
        if s < 86_400 { return "\(Int(s / 3600)) h ago" }
        let days = Int(s / 86_400)
        return days == 1 ? "yesterday" : "\(days) days ago"
    }

    /// "in 1 hour", "in 2 days" for reminders.
    static func offset(_ minutes: Int) -> String {
        if minutes % 10_080 == 0 { let w = minutes / 10_080; return w == 1 ? "1 week" : "\(w) weeks" }
        if minutes % 1440 == 0 { let d = minutes / 1440; return d == 1 ? "1 day" : "\(d) days" }
        if minutes % 60 == 0 { let h = minutes / 60; return h == 1 ? "1 hour" : "\(h) hours" }
        return "\(minutes) min"
    }
}
