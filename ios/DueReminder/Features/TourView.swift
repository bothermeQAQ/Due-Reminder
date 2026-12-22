import SwiftUI

/// The first-run tour: a few places a new student wouldn't guess, shown once on Today and again from Settings.
/// The one exception to "no teaching copy" (docs/DESIGN_SYSTEM.md, section 8). The web has the same steps
/// (src/components/app/Tour.tsx). Drawn here rather than with TipKit, which can't dim the page, step back or
/// point at a tab.
@MainActor @Observable
final class Tour {
    static let shared = Tour()

    struct Step: Identifiable, Equatable {
        struct Item: Equatable { let label: String; let text: String }
        let id: String
        let tab: String
        /// The first is what the bubble sits next to; the rest are lit as well.
        let targets: [String]
        let title: String
        var text: String?
        var items: [Item] = []
    }

    private(set) var steps: [Step] = []
    private(set) var index = 0
    /// "Replay tour" was tapped.
    private(set) var asked = false
    /// Each replay starts from fresh Today and More pages, not from the page Settings was opened on.
    private(set) var replays = 0
    /// Where each named place is on screen, in window coordinates.
    var frames: [String: CGRect] = [:]

    /// Today itself is showing, not a page opened from it.
    var todayOnTop = false

    var step: Step? { steps.indices.contains(index) ? steps[index] : nil }
    var isFirst: Bool { index == 0 }
    var isLast: Bool { index == steps.count - 1 }

    func replay() { asked = true; replays += 1 }
    func start(_ steps: [Step]) { index = 0; self.steps = steps }
    func next() { if !isLast { index += 1 } }
    func back() { if !isFirst { index -= 1 } }
    func reset() { steps = []; index = 0; asked = false }

    static func steps(hasTasks: Bool, canChat: Bool) -> [Step] {
        var list = [Step(id: "add", tab: "today", targets: ["add"], title: "Add a task in one line", text: "“HW 5 Friday 5pm” sets the date and time")]
        if hasTasks {
            list.append(Step(id: "copy", tab: "today", targets: ["copy"], title: "Copy for AI", text: "Paste your deadlines into any AI assistant"))
        }
        var items = [Step.Item(label: "Review", text: "Unclear dates wait here for you to confirm"), Step.Item(label: "Sources", text: "Canvas, syllabi and course sites")]
        if canChat { items.append(Step.Item(label: "Class chats", text: "Classmates in the same course")) }
        list.append(Step(id: "more", tab: "more", targets: ["review", "sources"] + (canChat ? ["chats"] : []) + ["moreTab"], title: "More", items: items))
        return list
    }
}

extension View {
    /// Names a place the tour can point at. Nil leaves the view alone.
    @ViewBuilder func tourTarget(_ name: String?) -> some View {
        if let name {
            background {
                GeometryReader { g in
                    let frame = g.frame(in: .global)
                    Color.clear
                        .onAppear { Tour.shared.frames[name] = frame }
                        .onChange(of: frame) { _, new in Tour.shared.frames[name] = new }
                }
            }
        } else { self }
    }

    /// Runs the tour over the tabs: by itself for a new account, or when Settings asks.
    func tour(tab: Binding<String>) -> some View { modifier(TourHost(tab: tab)) }
}

private struct TourHost: ViewModifier {
    @Binding var tab: String
    @Environment(AppModel.self) private var model
    @Environment(\.scenePhase) private var scenePhase
    private let tour = Tour.shared

    private struct Trigger: Equatable { let ready: Bool; let replays: Int }

    private var wanted: Bool {
        guard let me = model.me else { return false }
        if tour.asked { return true }
        // An older server doesn't say, so nothing is shown.
        return !me.isDemo && model.settings?.tourSeen?.ios == false && !UserDefaults.standard.bool(forKey: Self.key(me.id))
    }

    static func key(_ user: String) -> String { "tourSeen.\(user)" }

    func body(content: Content) -> some View {
        content
            .accessibilityHidden(tour.step != nil)
            .overlay {
                if let step = tour.step { TourOverlay(step: step, end: end) }
            }
            .onChange(of: tour.replays) { tab = "today" }
            .onChange(of: tour.step) { _, step in if let step { tab = step.tab } }
            .task(id: Trigger(ready: wanted && tour.step == nil && tab == "today" && tour.todayOnTop && scenePhase == .active && model.openTaskId == nil, replays: tour.replays)) {
                await startWhenFree()
            }
    }

    private func startWhenFree() async {
        guard wanted, tour.step == nil, tab == "today", tour.todayOnTop, scenePhase == .active, let user = model.me else { return }
        let open: [TaskItem]? = try? await model.api.get("/api/tasks?status=open&sort=due_asc")
        let chats: ChatHome? = user.isDemo ? nil : try? await model.api.get("/api/chats")
        #if DEBUG
        if let wait = DebugLaunch.tourDelay { try? await Task.sleep(for: .seconds(wait)) }
        #endif
        // Never over a sheet, a menu or an alert.
        repeat {
            try? await Task.sleep(for: .milliseconds(700))
            if Task.isCancelled { return }
        } while Self.covered || !tour.todayOnTop || tour.frames["add"] == nil
        guard model.me?.id == user.id, tab == "today" else { return }
        tour.start(Tour.steps(hasTasks: open?.isEmpty == false, canChat: chats.map { $0.ineligible == nil || !$0.rooms.isEmpty } ?? false))
    }

    private static var covered: Bool {
        let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
        return windows.contains { $0.rootViewController?.presentedViewController != nil }
    }

    private func end() {
        tour.reset()
        tab = "today"
        guard let id = model.me?.id else { return }
        // Also kept here, so it stays away if the server can't be told now.
        UserDefaults.standard.set(true, forKey: Self.key(id))
        Task {
            if let s: Settings = try? await model.api.patch("/api/settings", ["tourSeen": "ios"]), model.me?.id == id { model.settings = s }
        }
    }
}

private struct TourOverlay: View {
    let step: Tour.Step
    let end: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @AccessibilityFocusState private var focused: Bool
    private let tour = Tour.shared

    var body: some View {
        GeometryReader { g in
            let origin = g.frame(in: .global).origin
            let holes = step.targets.compactMap { tour.frames[$0] }.map { $0.offsetBy(dx: -origin.x, dy: -origin.y).insetBy(dx: -8, dy: -6) }
            ZStack(alignment: .topLeading) {
                Spotlight(holes: holes)
                    .fill(.black.opacity(0.5), style: FillStyle(eoFill: true))
                    .contentShape(Rectangle())
                    .onTapGesture {}
                    .accessibilityHidden(true)
                bubble(beside: lit(holes), in: g.size, safe: g.safeAreaInsets)
            }
            .task(id: Place(step: step.id, size: g.size)) { await findToolbarItem() }
        }
        .ignoresSafeArea()
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(.isModal)
        .accessibilityAction(.escape) { end() }
        .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: step)
        .transition(.opacity)
        .task(id: step.id) { focused = true }
    }

    private struct Place: Equatable { let step: String; let size: CGSize }

    /// The system draws toolbar items itself, so a SwiftUI view there can't say where it is: the bar is asked.
    /// Its page may still be coming back from another tab.
    private func findToolbarItem() async {
        guard step.targets == ["copy"] else { return }
        for _ in 0..<20 {
            if let frame = Self.toolbarItem(step.title) { tour.frames["copy"] = frame }
            try? await Task.sleep(for: .milliseconds(100))
            if Task.isCancelled { return }
        }
    }

    private static func toolbarItem(_ label: String) -> CGRect? {
        // Each view is visited once: a lazy search here would repeat itself at every level.
        func visible(_ root: UIView, where match: (UIView) -> Bool) -> [UIView] {
            var found: [UIView] = [], queue = [root]
            while let view = queue.popLast() {
                guard !view.isHidden, view.alpha > 0.01 else { continue }
                if match(view) { found.append(view) } else { queue += view.subviews }
            }
            return found
        }
        let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
        for bar in windows.flatMap({ visible($0) { $0 is UINavigationBar } }) {
            if let item = visible(bar, where: { $0.accessibilityLabel == label && $0.bounds.width > 0 }).first { return item.convert(item.bounds, to: nil) }
        }
        return nil
    }

    /// The rows together, without the tab at the other end of the screen.
    private func lit(_ holes: [CGRect]) -> CGRect? {
        let main = zip(step.targets.filter { tour.frames[$0] != nil }, holes).filter { $0.0 != "moreTab" }.map(\.1)
        return main.dropFirst().reduce(main.first) { $0?.union($1) }
    }

    /// On whichever side of the place has more room, scrolling if the text is too large to fit.
    @ViewBuilder private func bubble(beside target: CGRect?, in size: CGSize, safe: EdgeInsets) -> some View {
        let width = min(340, size.width - 32)
        let target = target ?? CGRect(x: size.width / 2, y: size.height / 2, width: 0, height: 0)
        let below = size.height - target.maxY >= target.minY
        let x = min(max(16, target.midX - width / 2), size.width - width - 16)
        ViewThatFits(in: .vertical) {
            card
            ScrollView { card }
        }
        .frame(width: width)
        .frame(maxHeight: .infinity, alignment: below ? .top : .bottom)
        .padding(.top, below ? target.maxY + 12 : max(safe.top, 50) + 8)
        .padding(.bottom, below ? max(safe.bottom, 24) + 8 : size.height - target.minY + 12)
        .offset(x: x)
    }

    private var card: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(step.title).font(.drTask.weight(.semibold)).foregroundStyle(DR.ink)
                .accessibilityAddTraits(.isHeader)
                .accessibilityFocused($focused)
            if let text = step.text { Text(text).font(.drSmall).foregroundStyle(DR.ink2) }
            ForEach(step.items, id: \.label) { item in
                VStack(alignment: .leading, spacing: 1) {
                    Text(item.label).font(.drSmall.weight(.semibold)).foregroundStyle(DR.ink)
                    Text(item.text).font(.drSmall).foregroundStyle(DR.ink2)
                }
                .padding(.top, 4)
                .accessibilityElement(children: .combine)
            }
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 0) { progress; Spacer(minLength: 8); buttons }
                VStack(alignment: .leading, spacing: 4) { progress; HStack(spacing: 0) { buttons } }
                VStack(alignment: .leading, spacing: 4) { progress; buttons }
            }
            .padding(.top, 6)
        }
        .fixedSize(horizontal: false, vertical: true)
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(DR.surface, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
    }

    private var progress: some View {
        Text("\(tour.index + 1) of \(tour.steps.count)").font(.drMeta).monospacedDigit().foregroundStyle(DR.ink3).fixedSize()
    }

    @ViewBuilder private var buttons: some View {
        if !tour.isLast {
            Button("Skip", action: end).buttonStyle(.drQuiet).keyboardShortcut(.cancelAction).fixedSize()
        }
        if !tour.isFirst {
            Button("Back") { tour.back() }.buttonStyle(.drQuiet).fixedSize()
        }
        Button(tour.isLast ? "Done" : "Next") { if tour.isLast { end() } else { tour.next() } }
            .buttonStyle(.drPrimary).keyboardShortcut(.defaultAction).fixedSize()
    }
}

/// The dimmed page with a clear place for each target.
private struct Spotlight: Shape {
    let holes: [CGRect]

    func path(in rect: CGRect) -> Path {
        var p = Path(rect)
        for hole in holes { p.addRoundedRect(in: hole, cornerSize: CGSize(width: 12, height: 12), style: .continuous) }
        return p
    }
}
