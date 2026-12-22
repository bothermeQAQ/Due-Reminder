import XCTest

/// Taps through the installed Debug app against scripts/local-review.sh and its made-up accounts:
///   scripts/local-review.sh ios-test [iphone|ipad]
/// Kept out of DueReminder.xcodeproj, so nothing here can reach a release build.
@MainActor
final class ReviewUITests: XCTestCase {
    private let server = "http://127.0.0.1:3107"
    private let app = XCUIApplication(bundleIdentifier: "app.duereminder.ios")

    override func setUp() async throws { continueAfterFailure = false }

    private func open(_ who: String, _ env: [String: String]) {
        app.terminate()
        app.launchEnvironment = env.merging([
            "DR_SERVER": server, "DR_PASSWORD": "local-review-only",
            "DR_EMAIL": who == "outsider" ? "outsider@elsewhere.example.org" : "\(who)@review.example.edu",
        ]) { a, _ in a }
        app.launch()
    }

    private func shot(_ name: String) {
        let a = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }

    private func chatPage(_ who: String) { open(who, ["DR_TAB": "more", "DR_PAGE": "chats"]) }
    private func element(_ text: String) -> XCUIElement { app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch }

    /// Somebody else acts through the API while the student's app is open.
    private func other(_ path: String, _ body: [String: Any]? = nil, session: URLSession) async throws -> [String: Any] {
        var r = URLRequest(url: URL(string: server + path)!)
        r.setValue(server, forHTTPHeaderField: "Origin")
        if let body {
            r.httpMethod = "POST"
            r.setValue("application/json", forHTTPHeaderField: "content-type")
            r.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let (data, response) = try await session.data(for: r)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200, path)
        return try JSONSerialization.jsonObject(with: data) as? [String: Any] ?? [:]
    }

    func testFindRowOpensFromItsEmptyMiddle() {
        chatPage("student")
        XCTAssertTrue(element("DATA 101").waitForExistence(timeout: 15))
        app.buttons["Find a chat"].firstMatch.tap()
        XCTAssertTrue(app.navigationBars["Find a class chat"].waitForExistence(timeout: 5))
        let row = app.buttons.matching(NSPredicate(format: "label CONTAINS 'MATH 20'")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 5))
        shot("find")
        let list = app.navigationBars["Find a class chat"].frame
        XCTAssertGreaterThan(row.frame.width, list.width * 0.7, "the row fills the list")
        // Between the course name and the chevron, where there is no text.
        row.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.5)).tap()
        XCTAssertTrue(app.buttons["Request to join"].waitForExistence(timeout: 5))
    }

    func testLeaveAndRejoinShowsTheChatAtOnce() async throws {
        chatPage("classmate")
        XCTAssertTrue(element("DATA 101").waitForExistence(timeout: 15))
        element("DATA 101").tap()
        let message = element("Study group meets in the library")
        XCTAssertTrue(message.waitForExistence(timeout: 10))
        app.buttons["Chat details"].tap()
        let leave = app.buttons["Leave chat"]
        for _ in 0..<4 where !leave.isHittable { app.swipeUp() }
        leave.tap()
        // Another member, signed in beforehand so only the message itself is timed.
        let session = URLSession(configuration: .ephemeral)
        _ = try await other("/api/auth/login", ["email": "student@review.example.edu", "password": "local-review-only"], session: session)
        let rooms = try await other("/api/chats", session: session)["rooms"] as! [[String: Any]]
        let room = rooms.first { $0["courseCode"] as? String == "DATA 101" }!["id"] as! String
        app.buttons["Leave"].firstMatch.tap()
        let rejoin = app.buttons["Rejoin"]
        XCTAssertTrue(rejoin.waitForExistence(timeout: 10))
        XCTAssertFalse(message.exists)
        rejoin.tap()
        // The old wait was 20 seconds.
        XCTAssertTrue(message.waitForExistence(timeout: 5))
        // What others write arrives as quickly, before this member has sent anything.
        let news = "News \(UUID().uuidString.prefix(8))"
        XCTAssertFalse(element(news).exists)
        _ = try await other("/api/chats/\(room)/messages", ["body": news, "clientId": UUID().uuidString.lowercased(), "replyToId": NSNull()], session: session)
        XCTAssertTrue(element(news).waitForExistence(timeout: 5), "another member's message within 5 seconds")
        let box = app.textViews["Message DATA 101"].exists ? app.textViews["Message DATA 101"] : app.textFields["Message DATA 101"]
        XCTAssertTrue(box.waitForExistence(timeout: 3))
        box.tap()
        box.typeText("Back again")
        app.buttons["Send"].firstMatch.tap()
        XCTAssertTrue(element("Back again").waitForExistence(timeout: 5))
        shot("rejoined")
    }

    func testRemovalClearsTheScreenAndStopsSending() async throws {
        chatPage("student")
        XCTAssertTrue(element("DATA 101").waitForExistence(timeout: 15))
        element("DATA 101").tap()
        let message = element("Study group meets in the library")
        XCTAssertTrue(message.waitForExistence(timeout: 10))
        let box = app.textViews["Message DATA 101"].exists ? app.textViews["Message DATA 101"] : app.textFields["Message DATA 101"]
        box.tap()
        box.typeText("Too late")

        let session = URLSession(configuration: .ephemeral)
        _ = try await other("/api/auth/login", ["email": "admin@review.example.edu", "password": "local-review-only"], session: session)
        let rooms = try await other("/api/admin/chats/rooms", session: session)["rooms"] as! [[String: Any]]
        let room = rooms.first { $0["courseCode"] as? String == "DATA 101" }!["id"] as! String
        let members = try await other("/api/admin/chats/rooms/\(room)/members", session: session)["members"] as! [[String: Any]]
        let me = members.first { $0["name"] as? String == "Sam" }!["id"] as! String
        _ = try await other("/api/admin/chats/rooms/\(room)/members/\(me)", ["type": "remove"], session: session)
        // Straight away, before the next check, or after it if that came first.
        if app.buttons["Send"].firstMatch.exists { app.buttons["Send"].firstMatch.tap() }
        XCTAssertTrue(element("Removed from this chat").waitForExistence(timeout: 8))
        shot("removed")
        XCTAssertFalse(message.exists)
        XCTAssertFalse(element("Too late").exists)
        XCTAssertFalse(app.buttons["Send"].exists)
    }

    func testCalendarCopiesTheShownDates() async throws {
        open("student", ["DR_TAB": "calendar"])
        XCTAssertTrue(app.buttons["Month"].waitForExistence(timeout: 15))
        for view in ["Month", "Week", "Agenda"] {
            app.buttons[view].firstMatch.tap()
            app.buttons["Copy for AI"].firstMatch.tap()
            let period = app.buttons.matching(NSPredicate(format: "label MATCHES %@", "[A-Z][a-z]{2} [0-9]+(, [0-9]{4})? – .*[0-9]+")).firstMatch
            XCTAssertTrue(period.waitForExistence(timeout: 5), view)
            shot("calendar \(view)")
            let board = UIPasteboard.general, before = board.changeCount
            period.tap()
            // The "Copied" message can be gone before the test looks, the clipboard isn't.
            for _ in 0..<20 where board.changeCount == before { try await Task.sleep(for: .milliseconds(250)) }
            XCTAssertGreaterThan(board.changeCount, before, view)
            XCTAssertTrue(board.hasStrings, view)
        }
    }

    func testDeadEndsOfferAWayToAsk() {
        chatPage("student")
        XCTAssertTrue(element("HIST 10").waitForExistence(timeout: 15) || element("DATA 101").exists)
        app.buttons["Find a chat"].firstMatch.tap()
        let search = app.searchFields.firstMatch
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        search.tap()
        search.typeText("ZZZ")
        XCTAssertTrue(element("Request a chat").waitForExistence(timeout: 5))
        chatPage("banned")
        XCTAssertTrue(element("Appeal").waitForExistence(timeout: 15))
        shot("banned")
        chatPage("outsider")
        XCTAssertTrue(element("Request a chat").waitForExistence(timeout: 15))
        shot("no school")
    }
}
