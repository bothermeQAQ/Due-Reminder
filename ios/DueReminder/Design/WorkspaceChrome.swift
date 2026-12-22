import SwiftUI

/// The phone uses the same title and destination artwork as the compact web workspace.
struct WorkspaceTitle: View {
    let title: String
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass

    var body: some View {
        if horizontalSizeClass != .regular {
            Text(title)
                .font(.custom("DMSans-Semibold", size: typeSize.isAccessibilitySize ? 21 : 27, relativeTo: .title2))
                .tracking(-0.9)
                .foregroundStyle(DR.ink)
                .accessibilityAddTraits(.isHeader)
                .listRowInsets(EdgeInsets(top: 14, leading: 16, bottom: 2, trailing: 16))
                .listRowSeparator(.hidden)
        }
    }
}

private struct WorkspaceNavigation: ViewModifier {
    let title: String
    let add: (() -> Void)?
    let showsSearch: Bool
    let copy: [AIScopeChoice]
    let copyTasks: [TaskItem]?
    @Environment(\.searchWorkspace) private var search
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass

    func body(content: Content) -> some View {
        // One chain for both layouts, so a page keeps its scroll position when the width class
        // changes (folding or unfolding the device); only the values switch.
        let compact = horizontalSizeClass != .regular
        content
            .navigationTitle(compact ? "" : title)
            .navigationBarTitleDisplayMode(compact ? .inline : .large)
            // The compact bar takes the page color; the wide layout keeps the system's (its pages have no bottom bar).
            .toolbarBackground(DR.bg, for: compact ? .navigationBar : .bottomBar)
            .toolbarBackground(compact ? .visible : .automatic, for: .navigationBar)
            .toolbar {
                if compact {
                    ToolbarItem(placement: .topBarLeading) {
                        HStack(spacing: 7) {
                            LogoMark(size: 26)
                            Text("Due Reminder")
                                .font(.custom("DMSans-Semibold", size: 16, relativeTo: .callout))
                                .tracking(-0.4).foregroundStyle(DR.ink)
                        }
                        .fixedSize(horizontal: true, vertical: false)
                        .accessibilityElement(children: .combine)
                    }
                    .unframed()
                    ToolbarItemGroup(placement: .topBarTrailing) {
                        if !copy.isEmpty {
                            CopyForAIMenu(choices: copy, tasks: copyTasks)
                        }
                        if showsSearch, let search {
                            Button("Search tasks", systemImage: "magnifyingglass", action: search)
                        }
                        if let add {
                            Button("Add a task", systemImage: "plus", action: add)
                        }
                    }
                    .unframed()
                } else {
                    if !copy.isEmpty {
                        ToolbarItem(placement: .primaryAction) {
                            CopyForAIMenu(choices: copy, tasks: copyTasks)
                        }
                    }
                    if let add {
                        ToolbarItem(placement: .primaryAction) {
                            Button("Add a task", systemImage: "plus", action: add)
                        }
                    }
                }
            }
    }
}

private extension ToolbarContent {
    @ToolbarContentBuilder func unframed() -> some ToolbarContent {
        if #available(iOS 26, *) { sharedBackgroundVisibility(.hidden) } else { self }
    }
}

extension View {
    /// `copy`: the page's "Copy for AI" choices, from `copyTasks` (every open task when nil).
    func workspaceNavigation(_ title: String, showsSearch: Bool = true, copy: [AIScopeChoice] = [], copyTasks: [TaskItem]? = nil, add: (() -> Void)? = nil) -> some View {
        modifier(WorkspaceNavigation(title: title, add: add, showsSearch: showsSearch, copy: copy, copyTasks: copyTasks))
    }
}

private struct SearchWorkspaceKey: EnvironmentKey {
    static let defaultValue: (() -> Void)? = nil
}

extension EnvironmentValues {
    var searchWorkspace: (() -> Void)? {
        get { self[SearchWorkspaceKey.self] }
        set { self[SearchWorkspaceKey.self] = newValue }
    }
}

enum WorkspaceTab: String, CaseIterable {
    case today, upcoming, calendar, tasks, more

    var title: String { rawValue.capitalized }
    var ink: Color {
        switch self {
        case .today: DR.accentText
        case .upcoming: DR.warn
        case .calendar: DR.leaf
        case .tasks, .more: DR.ink2
        }
    }
    var wash: Color {
        switch self {
        case .today: DR.accentSoft
        case .upcoming: DR.warnSoft
        case .calendar: DR.leafSoft
        case .tasks, .more: DR.surface2
        }
    }

    @ViewBuilder var icon: some View {
        if self == .more {
            Image(systemName: "line.3.horizontal").font(.system(size: 17, weight: .regular))
        } else {
            Image("Agenda" + title).resizable().scaledToFit().frame(width: 21, height: 21)
        }
    }
}

struct PhoneTabBar: View {
    @Binding var selection: String
    let alerts: Int

    var body: some View {
        HStack(spacing: 0) {
            ForEach(WorkspaceTab.allCases, id: \.self) { tab in
                let selected = selection == tab.rawValue
                Button {
                    selection = tab.rawValue
                } label: {
                    VStack(spacing: 2) {
                        tab.icon
                            .foregroundStyle(tab.ink)
                            .frame(width: 38, height: 24)
                            .background(selected ? tab.wash : .clear, in: RoundedRectangle(cornerRadius: 9))
                            .overlay(alignment: .topTrailing) {
                                if tab == .more && alerts > 0 {
                                    Circle().fill(DR.danger).frame(width: 7, height: 7)
                                }
                            }
                        Text(tab.title)
                            .font(.custom(selected ? "DMSans-Semibold" : "DMSans-Medium", size: 11, relativeTo: .caption2))
                            .foregroundStyle(selected ? DR.ink : DR.ink3)
                    }
                    .frame(maxWidth: .infinity, minHeight: 51)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .tourTarget(tab == .more ? "moreTab" : nil)
                .accessibilityLabel(tab.title)
                .accessibilityValue(tab == .more && alerts > 0 ? "\(alerts) alerts" : "")
                .accessibilityAddTraits(selected ? .isSelected : [])
            }
        }
        .padding(.horizontal, 6)
        .padding(.top, 3)
        .background(DR.sidebar)
        .overlay(alignment: .top) { Rectangle().fill(DR.line).frame(height: 1) }
    }
}

/// Compact view switcher uses the web's outlined rail. At large text sizes a menu
/// leaves room for the selected label and the system's full-size list of choices.
struct WorkspacePicker: View {
    let label: String
    @Binding var selection: String
    let choices: [(String, String)]
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        ViewThatFits(in: .horizontal) {
            if !typeSize.isAccessibilitySize {
                HStack(spacing: 0) {
                    ForEach(choices, id: \.0) { key, title in
                        Button {
                            selection = key
                        } label: {
                            Text(title)
                                .font(.drMeta.weight(.medium))
                                .foregroundStyle(selection == key ? DR.ink : DR.ink3)
                                .padding(.horizontal, 10)
                                .padding(.vertical, 7)
                                .background(selection == key ? DR.surface2 : .clear, in: RoundedRectangle(cornerRadius: 6))
                                .frame(minHeight: 44)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(selection == key ? .isSelected : [])
                    }
                }
                .padding(.horizontal, 3)
                .background {
                    RoundedRectangle(cornerRadius: 9)
                        .strokeBorder(DR.lineStrong.opacity(0.55))
                        .padding(.vertical, 3)
                }
                .fixedSize(horizontal: true, vertical: false)
            }
            Menu {
                Picker(label, selection: $selection) {
                    ForEach(choices, id: \.0) { key, title in Text(title).tag(key) }
                }
            } label: {
                HStack(spacing: 5) {
                    Text(choices.first { $0.0 == selection }?.1 ?? label)
                    Image(systemName: "chevron.down").imageScale(.small)
                }
                .font(.drSmall).foregroundStyle(DR.ink)
                .padding(.horizontal, 10).frame(minHeight: 44)
                .background(DR.surface2, in: RoundedRectangle(cornerRadius: 8))
            }
            .accessibilityLabel(label)
            .accessibilityValue(choices.first { $0.0 == selection }?.1 ?? "")
        }
    }
}
