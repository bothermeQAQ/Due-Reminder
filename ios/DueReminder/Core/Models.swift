import Foundation

// Mirrors src/lib/types.ts — the same JSON the web app reads. Dates stay ISO strings, like the web.

struct CourseRef: Codable, Hashable, Identifiable {
    let id: String
    let code: String
    let name: String?
    let color: String
    let archived: Bool
}

struct RecentChange: Codable, Hashable {
    let field: String
    let from: String?
    let to: String?
    /// The value is a date with no time. Servers before this build leave these out.
    let fromAllDay: Bool?
    let toAllDay: Bool?
    let at: String
    let sourceType: String?
    let kind: String
}

struct TaskItem: Codable, Hashable, Identifiable {
    let id: String
    var title: String
    var type: String
    /// required, optional or conditional, as the source says. Servers before 1.2 leave it out.
    var requirement: String?
    var course: CourseRef?
    var description: String?
    var releaseAt: String?
    var startAt: String?
    var dueAt: String?
    var endAt: String?
    var lateDueAt: String?
    /// The late deadline has a date but no time (lateDueAt is the end of that day). Servers before 1.2 leave it out.
    var lateAllDay: Bool?
    var allDay: Bool
    var timezone: String
    var dateStatus: String
    var dateText: String?
    var status: String
    var completedAt: String?
    var submissionStatus: String
    var lifecycle: String
    var url: String?
    var confidence: Double
    var needsReview: Bool
    var sourceTypes: [String]
    var pendingConflicts: Int
    var reminderOffsets: [Int]?
    var recentChange: RecentChange?
    var lastSyncedAt: String?
    var isDemo: Bool
}

/// Free-form JSON (`Record<string, unknown>` on the web side).
enum JSONValue: Codable, Hashable {
    case string(String), number(Double), bool(Bool), object([String: JSONValue]), array([JSONValue]), null

    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { self = .null }
        else if let b = try? c.decode(Bool.self) { self = .bool(b) }
        else if let n = try? c.decode(Double.self) { self = .number(n) }
        else if let s = try? c.decode(String.self) { self = .string(s) }
        else if let a = try? c.decode([JSONValue].self) { self = .array(a) }
        else { self = .object(try c.decode([String: JSONValue].self)) }
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .string(let s): try c.encode(s)
        case .number(let n): try c.encode(n)
        case .bool(let b): try c.encode(b)
        case .object(let o): try c.encode(o)
        case .array(let a): try c.encode(a)
        case .null: try c.encodeNil()
        }
    }

    var string: String? { if case .string(let s) = self { return s }; return nil }
    var number: Double? { if case .number(let n) = self { return n }; return nil }
    var bool: Bool? { if case .bool(let b) = self { return b }; return nil }
}

struct SourceItem: Codable, Hashable, Identifiable {
    let id: String
    let sourceType: String
    let sourceLabel: String?
    let sourceUrl: String?
    let evidence: String?
    let evidenceLocation: [String: JSONValue]?
    let evidenceAt: String?
    let observedTitle: String?
    let observedDueAt: String?
    /// The source gave its due date with no time. Servers before this build leave it out.
    let observedAllDay: Bool?
    let observedLateDueAt: String?
    /// The source gave its late deadline as a date with no time. Servers before 1.2 leave it out.
    let observedLateAllDay: Bool?
    let confidence: Double
    let firstSeenAt: String
    let lastSeenAt: String
    let removedAt: String?
    let ownsDueDate: Bool
}

struct ChangeItem: Codable, Hashable, Identifiable {
    let id: String
    let field: String
    let oldValue: String?
    let newValue: String?
    /// For a deadline: the value is a date with no time. Servers before this build leave these out.
    let oldAllDay: Bool?
    let newAllDay: Bool?
    let kind: String
    let sourceType: String?
    let evidence: String?
    let changedAt: String
}

struct ConflictItem: Codable, Hashable, Identifiable {
    let id: String
    let taskId: String
    let taskTitle: String?
    let field: String
    let currentValue: String?
    let proposedValue: String?
    /// For a deadline: the value is a date with no time. Servers before this build leave these out.
    let currentAllDay: Bool?
    let proposedAllDay: Bool?
    let sourceType: String?
    let evidence: String?
    let reason: String
    let status: String
    let createdAt: String
}

struct TaskDetail: Decodable {
    let task: TaskItem
    let sources: [SourceItem]
    let changes: [ChangeItem]
    let conflicts: [ConflictItem]

    private enum K: String, CodingKey { case sources, changes, conflicts }

    init(from decoder: Decoder) throws {
        task = try TaskItem(from: decoder)
        let c = try decoder.container(keyedBy: K.self)
        sources = try c.decode([SourceItem].self, forKey: .sources)
        changes = try c.decode([ChangeItem].self, forKey: .changes)
        conflicts = try c.decode([ConflictItem].self, forKey: .conflicts)
    }
}

struct DashboardChange: Decodable, Hashable, Identifiable {
    let id: String
    let field: String
    let oldValue: String?
    let newValue: String?
    /// For a deadline: the value is a date with no time, named by its day in the task's `timezone`.
    let oldAllDay: Bool?
    let newAllDay: Bool?
    let timezone: String?
    let kind: String
    let sourceType: String?
    let changedAt: String
    let taskId: String
    let taskTitle: String
    let course: CourseRef?
}

struct Dashboard: Decodable {
    struct User: Decodable { let name: String?; let isDemo: Bool }
    struct Term: Decodable { let name: String; let week: Int?; let inFinals: Bool; let endDate: String }
    struct SourceHealth: Decodable, Hashable { let kind: String; let name: String; let status: String; let lastSyncedAt: String?; let detail: String }
    struct Setup: Decodable, Hashable, Identifiable { let id: String; let label: String; let done: Bool }

    let now: String
    let timezone: String
    let user: User
    let term: Term?
    let onboarded: Bool
    let overdue: [TaskItem]
    let today: [TaskItem]
    let week: [TaskItem]
    let exams: [TaskItem]
    let completed: [TaskItem]
    let needsDate: [TaskItem]
    let windows: [TaskItem]?
    let past: [TaskItem]
    let recentChanges: [DashboardChange]
    let conflicts: [ConflictItem]
    let pendingReviewItems: Int
    let sources: [SourceHealth]
    let setup: [Setup]
}

struct Summary: Decodable {
    struct Problem: Decodable, Hashable { let id: String; let label: String; let status: String }
    let today: Int
    let overdue: Int
    let review: Int
    let conflicts: Int
    let unread: Int
    let sourceProblems: [Problem]
    /// Unread class chat messages, muted chats left out. Optional: older servers don't send it.
    let chatUnread: Int?
}

struct AppUser: Decodable {
    let id: String
    let email: String
    let name: String?
    let timezone: String
    let isDemo: Bool
    let demoExpiresAt: String?
}

struct Course: Decodable, Hashable, Identifiable {
    let id: String
    let code: String
    let name: String?
    let color: String
    let archived: Bool
    let reminderOffsets: [Int]?
    let openCount: Int
    let muted: Bool
    let hidden: Bool
    let taskCount: Int
}

struct Term: Decodable, Hashable, Identifiable {
    let id: String
    let name: String
    let startDate: String
    let endDate: String
    let week1Start: String?
    let finalsStart: String?
    let finalsEnd: String?
    let timezone: String
}

/// A school's published term calendar (the web's TermPresetDTO).
struct TermPreset: Decodable, Hashable, Identifiable {
    let id: String
    let name: String
    let school: String
    let schools: [String]
    let startDate: String
    let endDate: String
}

struct TermList: Decodable {
    let terms: [Term]
    let presets: [TermPreset]?
    /// The school saved in Settings, when it was picked from the U.S. list.
    let school: School?
    /// That school's published calendar (verified dates).
    let schoolPresets: [TermPreset]?
    /// Typical dates for its calendar system, when it has no published calendar.
    let typical: [TermTemplate]?
}

/// A U.S. college from the federal IPEDS directory (the web's SchoolDTO).
struct School: Decodable, Hashable, Identifiable {
    let id: Int
    let name: String
    let city: String
    let state: String
    let web: String?
    let calendar: String?
    let level: Int

    var place: String { "\(city), \(state)" }
}

struct SchoolList: Decodable { let schools: [School] }

/// Typical term dates for a calendar system: a starting point the student can adjust.
struct TermTemplate: Decodable, Hashable, Identifiable {
    let id: String
    let name: String
    let startDate: String
    let endDate: String
    let week1Start: String?
    let finalsStart: String?
    let finalsEnd: String?
    let calendar: String
}

/// A school's Canvas, from Instructure's public directory.
struct CanvasSchool: Decodable, Hashable, Identifiable {
    let name: String
    let domain: String
    var id: String { domain }
}

struct CanvasSchoolList: Decodable { let results: [CanvasSchool] }

/// "UCSD", "UC San Diego" → the same key (src/lib/school.ts).
func schoolKey(_ s: String) -> String { s.lowercased().filter { $0.isLetter || $0.isNumber }.filter(\.isASCII) }

struct TourSeen: Decodable { let web: Bool; let ios: Bool }

struct Settings: Decodable {
    struct User: Decodable { let id: String; let email: String; let name: String?; let timezone: String; let isDemo: Bool; let demoExpiresAt: String? }
    struct Channels: Codable { var inApp: Bool; var email: Bool; var push: Bool }
    struct Capabilities: Decodable { let emailConfigured: Bool; let pushConfigured: Bool; let gmailConfigured: Bool; let schedulerMode: String; let aiConfigured: Bool? }

    let user: User
    var reminderOffsets: [Int]
    var channels: Channels
    var digestEnabled: Bool
    var digestHour: Int
    var overdueAlerts: Bool
    var changeAlerts: Bool
    var newTaskAlerts: Bool
    var syncIntervalMinutes: Int
    var autoImportThreshold: Double
    let currentTermId: String?
    let school: String?
    let schoolId: Int?
    let canvasDomain: String?
    let onboardedAt: String?
    /// Where the first-run tour has been shown. Optional: older servers don't send it.
    let tourSeen: TourSeen?
    let aiDecisionAt: String?
    let allowAiProcessing: Bool?
    let allowAiForGmail: Bool?
    let calendarFeedPath: String?
    let capabilities: Capabilities
}

/// The AI notice this app shows. A yes counts only to the server's current notice; the server reports a yes
/// to an earlier one as no answer, so the student is asked again on whichever device they use next.
enum AINotice {
    static let current = "ai-v2"
}

struct NotificationItem: Decodable, Hashable, Identifiable {
    let id: String
    let kind: String
    let title: String
    let body: String
    let url: String?
    let taskId: String?
    let createdAt: String
    let readAt: String?
}

struct NotificationList: Decodable {
    let items: [NotificationItem]
    let unread: Int
}

struct ImportItem: Decodable, Hashable, Identifiable {
    struct Candidate: Decodable, Hashable {
        let title: String
        let type: String
        let courseCode: String?
        let courseName: String?
        let dueAt: String?
        let startAt: String?
        let endAt: String?
        let allDay: Bool
        /// The source's time zone: a date with no time is named by its day there.
        let timezone: String?
        let dateStatus: String
        let dateText: String?
        let evidence: String
        let page: Int?
        let confidence: Double
        let warnings: [String]
        let intent: String?
    }

    let id: String
    var decision: String
    let previewAction: String?
    let previewNote: String?
    let candidate: Candidate
}

struct ImportBatch: Decodable, Hashable, Identifiable {
    struct Counts: Decodable, Hashable { let total: Int; let pending: Int; let accepted: Int; let rejected: Int }
    let id: String
    let sourceType: String
    let label: String
    let status: String
    let createdAt: String
    let counts: Counts
    var items: [ImportItem]?
}

struct Integration: Decodable, Hashable, Identifiable {
    let id: String
    let kind: String
    let label: String
    let status: String
    let target: String?
    let config: [String: JSONValue]
    let autoSync: Bool
    let lastSyncedAt: String?
    let lastSyncStatus: String?
    let lastError: String?
}

struct CatalogEntry: Decodable, Hashable, Identifiable {
    struct Method: Decodable, Hashable { let id: String; let name: String; let available: Bool }
    let kind: String
    let name: String
    let summary: String
    let status: String
    let statusDetail: String
    let methods: [Method]
    let connections: [Integration]
    var id: String { kind }
}

struct QuickAddResult: Decodable, Equatable {
    let text: String
    let title: String
    let type: String
    let courseId: String?
    let unknownCourseCode: String?
    let dueAt: String?
    let allDay: Bool
    let dateText: String?
}

struct Created: Decodable { let id: String }
struct OK: Decodable {}
