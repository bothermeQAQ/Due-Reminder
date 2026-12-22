import Foundation

// Checks the iOS Copy for AI module against the prompts the web module saved in
// tests/fixtures/copy-for-ai.json, so both platforms copy the same text. Runs on a Mac:
//   scripts/check-ios-copy-for-ai.sh

struct Fixture: Decodable {
    struct Scope: Decodable { let kind: String; let id: String?; let from: String?; let to: String? }
    struct Case: Decodable {
        let name: String
        let tz: String
        let now: String
        let scope: Scope
        let set: String
        let count: Int
        let expected: String?
    }
    let sets: [String: [TaskItem]]
    let cases: [Case]
}

let path = CommandLine.arguments.dropFirst().first ?? "tests/fixtures/copy-for-ai.json"
let fixture = try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: URL(fileURLWithPath: path)))
var failed = 0
for c in fixture.cases {
    let scope: AIScope
    switch c.scope.kind {
    case "task": scope = .task(c.scope.id ?? "")
    case "course": scope = .course(c.scope.id ?? "")
    case "today": scope = .today
    case "next7": scope = .next7
    case "range": scope = .range(from: c.scope.from ?? "", to: c.scope.to ?? "")
    default: scope = .open
    }
    let started = Date()
    let result = CopyForAI.prompt(fixture.sets[c.set] ?? [], scope: scope, clock: Clock(c.tz), now: ISO.date(c.now)!)
    let ms = Int(Date().timeIntervalSince(started) * 1000)
    if result?.text == c.expected && (result?.count ?? 0) == c.count {
        print("PASS \(c.name) (\(c.count), \(ms) ms)")
        continue
    }
    failed += 1
    print("FAIL \(c.name): count \(result?.count ?? 0), expected \(c.count)")
    let got = (result?.text ?? "nil").components(separatedBy: "\n")
    let want = (c.expected ?? "nil").components(separatedBy: "\n")
    for i in 0..<max(got.count, want.count) where i >= got.count || i >= want.count || got[i] != want[i] {
        print("  line \(i + 1)\n    got:  \(i < got.count ? got[i] : "—")\n    want: \(i < want.count ? want[i] : "—")")
    }
}

// A large export: every task listed, in order, quickly.
let many = (0..<2000).map { i -> TaskItem in
    var t = fixture.sets["large"]![i % 60]
    t = TaskItem(id: "bulk-\(i)", title: "Problem set \(i)", type: "assignment", requirement: nil, course: t.course, description: nil, releaseAt: nil, startAt: nil,
                 dueAt: ISO.string(Date(timeIntervalSince1970: 1_799_740_740 + Double(i) * 3600)), endAt: nil, lateDueAt: nil, lateAllDay: nil, allDay: false,
                 timezone: "America/Los_Angeles", dateStatus: "confirmed", dateText: nil, status: "open", completedAt: nil, submissionStatus: "unknown",
                 lifecycle: "active", url: nil, confidence: 1, needsReview: false, sourceTypes: [], pendingConflicts: 0, reminderOffsets: nil,
                 recentChange: nil, lastSyncedAt: nil, isDemo: false)
    return t
}
let started = Date()
let big = CopyForAI.prompt(many.reversed(), scope: .open, clock: Clock("America/Los_Angeles"), now: ISO.date("2027-01-11T20:00:00Z")!)
let bigMs = Int(Date().timeIntervalSince(started) * 1000)
let all = big?.text.components(separatedBy: "\n") ?? []
let listed = all.drop { !$0.hasPrefix("Time zone: ") }.filter { $0.hasPrefix("- ") }
let inOrder = listed.first?.contains("Problem set 0\"") == true && listed.last?.contains("Problem set 1999\"") == true
if big?.count == 2000 && listed.count == 2000 && inOrder && bigMs < 3000 { print("PASS 2,000 tasks (\(bigMs) ms)") } else { failed += 1; print("FAIL 2,000 tasks: \(big?.count ?? 0) listed, in order: \(inOrder), \(bigMs) ms") }

print(failed == 0 ? "All passed" : "\(failed) failed")
exit(failed == 0 ? 0 : 1)
