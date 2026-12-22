import SwiftUI
import UIKit

/// One choice in a "Copy for AI" menu.
struct AIScopeChoice: Identifiable {
    let label: String
    let scope: AIScope
    var id: AIScope { scope }
}

extension AppModel {
    /// Copies a scope's prompt (Core/CopyForAI.swift) and says how many tasks it lists. Without
    /// `tasks`, every open task is read: from the server, or the saved copy when offline.
    func copyForAI(_ scope: AIScope, from tasks: [TaskItem]? = nil) async {
        guard phase == .signedIn, !Task.isCancelled else { return }
        let request = UUID()
        copyRequestID = request
        let session = api.sessionVersion
        let owner = me?.id
        let initialRevision = revision
        let board = UIPasteboard.general
        let before = board.changeCount
        // A slower fetch must never undo a newer copy or cross an account change.
        func isCurrent() -> Bool {
            !Task.isCancelled && copyRequestID == request && session == api.sessionVersion
                && me?.id == owner && phase == .signedIn && board.changeCount == before
        }
        let haptics = UINotificationFeedbackGenerator()
        haptics.prepare()
        var list = tasks
        if list == nil {
            do {
                let open: [TaskItem] = try await api.get("/api/tasks?status=open&sort=due_asc")
                guard isCurrent() else { return }
                guard revision == initialRevision else {
                    show("Tasks changed. Try again.")
                    return
                }
                list = open
            } catch is CancellationError {
                return
            } catch {
                guard isCurrent() else { return }
                haptics.notificationOccurred(.error)
                show(handle(error))
                return
            }
        }
        // A task marked done a moment ago is done here too, before the server answers.
        let shown = (list ?? []).filter { doneOverrides[$0.id] != true }
        guard let prompt = CopyForAI.prompt(shown, scope: scope, clock: clock, now: Date()) else {
            haptics.notificationOccurred(.warning)
            show("Nothing to copy")
            return
        }
        guard isCurrent() else { return }
        board.string = prompt.text
        guard board.changeCount != before else {
            haptics.notificationOccurred(.error)
            show("Couldn’t copy")
            return
        }
        haptics.notificationOccurred(.success)
        show(prompt.count == 1 ? "Copied 1 task" : "Copied \(prompt.count) tasks")
    }
}

/// "Copy for AI" in a page's toolbar, with the page's own scope first.
struct CopyForAIMenu: View {
    @Environment(AppModel.self) private var model
    let choices: [AIScopeChoice]
    var tasks: [TaskItem]?

    var body: some View {
        Menu {
            Section("Copy for AI") {
                ForEach(choices) { choice in
                    Button(choice.label) { Task { await model.copyForAI(choice.scope, from: tasks) } }
                }
            }
        } label: {
            Label("Copy for AI", systemImage: "doc.on.doc")
        }
    }
}
