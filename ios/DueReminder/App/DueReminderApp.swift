import SwiftUI
import UserNotifications

@main
struct DueReminderApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @State private var model = AppModel.shared
    @AppStorage("appearance") private var appearance = "system"
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
                .tint(DR.accent)
                .task { await model.launch() }
                .onAppear { Appearance.apply(appearance) }
                .onChange(of: appearance) { _, value in Appearance.apply(value) }
                .onChange(of: scenePhase) { _, phase in
                    // Coming back to the app: pick up anything that changed on the web or in a sync.
                    if phase == .active { Task { await model.becameActive() } }
                }
        }
    }
}

/// Light / dark / system for every window, sheets included. (`preferredColorScheme(nil)` doesn't
/// reliably switch back to the system setting once a scheme was forced.)
enum Appearance {
    @MainActor static func apply(_ value: String) {
        let style: UIUserInterfaceStyle = value == "light" ? .light : value == "dark" ? .dark : .unspecified
        for scene in UIApplication.shared.connectedScenes {
            (scene as? UIWindowScene)?.windows.forEach { $0.overrideUserInterfaceStyle = style }
        }
    }
}

final class AppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = Reminders.shared
        Reminders.registerCategories()
        Reminders.registerBackgroundRefresh()
        return true
    }
}

struct RootView: View {
    @Environment(AppModel.self) private var model

    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        Group {
            switch model.phase {
            case .launching:
                VStack(spacing: 14) {
                    LogoMark(size: 56)
                    ProgressView()
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(DR.bg)
            case .signedOut:
                SignInView()
            case .signedIn:
                Group {
                    if let settings = model.settings {
                        AIConsent(settings: settings) { workspace }.id(settings.user.id)
                    } else { workspace }
                }
                .task(id: scenePhase) {
                    guard scenePhase == .active, !DebugLaunch.demo, DebugLaunch.account == nil, Reminders.shared.enabled,
                          await Reminders.shared.authorizationStatus() == .notDetermined else { return }
                    if await Reminders.shared.requestPermission() {
                        await Reminders.shared.refresh(model)
                    }
                }
            }
        }
        .overlay(alignment: .bottom) { ToastView() }
        .animation(.default, value: model.phase)
        .animation(.default, value: model.needsSetup)
    }

    @ViewBuilder private var workspace: some View {
        if model.needsSetup { SetupView() } else { MainTabs().id(model.me?.id) }
    }

}

struct MainTabs: View {
    @Environment(AppModel.self) private var model
    @State private var tab = DebugLaunch.tab ?? "today"

    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @State private var searching = false

    private var phoneBar: Bool {
        horizontalSizeClass != .regular
    }

    var body: some View {
        @Bindable var model = model
        // The phone's own tab bar sits below the pages rather than over them: a safe-area inset on
        // the TabView doesn't reach the lists inside it, so their last rows ended up behind the bar.
        VStack(spacing: 0) {
            TabView(selection: $tab) {
                TodayView()
                    .id(Tour.shared.replays)
                    .toolbar(phoneBar ? .hidden : .automatic, for: .tabBar)
                    .tabItem { Label("Today", systemImage: "sun.horizon") }
                    .tag("today")
                UpcomingView()
                    .toolbar(phoneBar ? .hidden : .automatic, for: .tabBar)
                    .tabItem { Label("Upcoming", systemImage: "tray.full") }
                    .tag("upcoming")
                CalendarScreen()
                    .toolbar(phoneBar ? .hidden : .automatic, for: .tabBar)
                    .tabItem { Label("Calendar", systemImage: "calendar") }
                    .tag("calendar")
                TasksView(searching: $searching)
                    .toolbar(phoneBar ? .hidden : .automatic, for: .tabBar)
                    .tabItem { Label("Tasks", systemImage: "checklist") }
                    .tag("tasks")
                MoreView()
                    .id(Tour.shared.replays)
                    .toolbar(phoneBar ? .hidden : .automatic, for: .tabBar)
                    .tabItem { Label("More", systemImage: "line.3.horizontal") }
                    .badge(moreBadge)
                    .tag("more")
            }
            .environment(\.searchWorkspace, {
                tab = "tasks"
                searching = true
            })
            if phoneBar && !model.chatOpen {
                if typeSize.isAccessibilitySize {
                    Menu {
                        Picker("Page", selection: $tab) {
                            ForEach(WorkspaceTab.allCases, id: \.self) { item in
                                Text(item == .more && moreBadge > 0 ? "More (\(moreBadge) alerts)" : item.title).tag(item.rawValue)
                            }
                        }
                    } label: {
                        HStack {
                            Image(systemName: "square.grid.2x2")
                            Text(tab.capitalized)
                            Spacer()
                            Image(systemName: "chevron.up.chevron.down")
                        }
                        .font(.drSmall).foregroundStyle(DR.ink)
                        .padding(.horizontal, 20).padding(.vertical, 6)
                        .frame(minHeight: 44).background(DR.sidebar)
                    }
                    .buttonStyle(.plain)
                    .frame(maxWidth: .infinity)
                    .background { DR.sidebar.ignoresSafeArea(.container, edges: .bottom) }
                    .accessibilityLabel("Switch page")
                    .accessibilityValue(tab.capitalized)
                } else {
                    PhoneTabBar(selection: $tab, alerts: moreBadge)
                }
            }
        }
        .tour(tab: $tab)
        .sheet(item: Binding(get: { model.openTaskId.map(TaskRef.init) }, set: { model.openTaskId = $0?.id })) { ref in
            TaskDetailView(taskId: ref.id)
                .environment(model)
        }
    }

    private var moreBadge: Int {
        guard let s = model.summary else { return 0 }
        // Review has its own line on Today. Chat totals already exclude muted rooms.
        return s.unread + (s.chatUnread ?? 0) + s.sourceProblems.count
    }
}

/// First row of every page while the server can't be reached.
struct OfflineRow: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        if model.offline {
            HStack(spacing: 8) {
                Image(systemName: "wifi.slash").foregroundStyle(DR.warn)
                Text("Offline").foregroundStyle(DR.ink)
                Spacer(minLength: 4)
                Button("Retry") { Task { await model.changed() } }
                    .buttonStyle(.borderless)
                    .fontWeight(.semibold)
                    .foregroundStyle(DR.accentText)
            }
            .font(.drMeta)
            .padding(.horizontal, 12)
            .padding(.vertical, 9)
            .background(DR.warnSoft, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .listRowSeparator(.hidden)
            .listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 4, trailing: 16))
            .accessibilityElement(children: .combine)
        }
    }
}

struct TaskRef: Identifiable { let id: String }
