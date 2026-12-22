import Foundation

// Class chat API shapes (src/lib/chat-types.ts). Chat responses are never saved to the offline copy.

struct ChatRequest: Decodable, Hashable {
    let id: String
    let reference: String
    let kind: String
    let status: String
    let displayName: String
    let section: String?
    let createdAt: String
    let decidedAt: String?
    let reason: String?
    let note: String?
}

struct ChatSelf: Decodable, Hashable {
    let id: String
    let displayName: String
    let role: String
    let notificationsMuted: Bool
    let lastReadSeq: Int
    let silencedUntil: String?
}

struct ChatAccess: Decodable, Hashable {
    let state: String
    let canRead: Bool
    let canPost: Bool
    let canRequest: Bool
    let canRejoin: Bool
    let canContact: Bool
    let isModerator: Bool
    let reapplyAt: String?
    let declines: Int
    let silencedUntil: String?
    let request: ChatRequest?
}

struct ChatRoom: Decodable, Hashable, Identifiable {
    let id: String
    let courseCode: String
    let courseTitle: String?
    let termLabel: String
    let section: String?
    let school: String
    let phase: String
    let endsOn: String
    let pinnedNotice: String?
    let pinnedAt: String?
    let verificationNote: String?
    let access: ChatAccess
    let me: ChatSelf?
    let lastEventSeq: Int?
    let rules: [String]
    let rulesVersion: String

    var readOnly: Bool { phase == "ended" || phase == "closed" }
}

struct ChatListItem: Decodable, Hashable, Identifiable {
    let id: String
    let courseCode: String
    let courseTitle: String?
    let termLabel: String
    let school: String
    let phase: String
    let state: String
    let unread: Int
    let muted: Bool
    let lastMessageAt: String?

    /// The word shown on the row, if any (same as the web's listStatus).
    var status: String? {
        switch state {
        case "member": return phase == "open" ? nil : "Read-only"
        case "pending": return "Requested"
        case "rejected": return "Declined"
        case "reverify", "email_changed": return "Confirm enrollment"
        case "removed": return "Removed"
        default: return nil
        }
    }
}

struct ChatHome: Decodable {
    let rooms: [ChatListItem]
    let ineligible: String?
    let schools: [String]
    let staff: Bool
}

struct ChatDirectory: Decodable {
    let rooms: [ChatListItem]
    let ineligible: String?
}

struct CourseChat: Decodable {
    let room: ChatListItem?
    let others: [ChatListItem]
    let ineligible: String?

    var choices: [ChatListItem] { [room].compactMap { $0 } + others }
}

struct ChatMessage: Decodable, Hashable, Identifiable {
    struct Author: Decodable, Hashable {
        let memberId: String
        let name: String
        let role: String
        let isSelf: Bool
        private enum CodingKeys: String, CodingKey { case memberId, name, role, isSelf = "self" }
    }
    struct Reply: Decodable, Hashable {
        let id: String
        let name: String?
        let excerpt: String?
        let available: Bool
    }
    let id: String
    let seq: Int
    let changedSeq: Int
    let state: String
    let body: String
    let createdAt: String
    let author: Author?
    var replyTo: Reply?
    let held: String?
    let clientId: String?

    var isGone: Bool { state == "deleted" || state == "removed" }
}

struct ChatPage: Decodable {
    let messages: [ChatMessage]
    let hasMore: Bool
    let lastEventSeq: Int
    let blockVersion: String?
}

struct ChatUpdates: Decodable {
    let messages: [ChatMessage]
    let lastEventSeq: Int
    let blockVersion: String?
    let reset: Bool
    let room: ChatRoom
}

struct ChatMember: Decodable, Hashable, Identifiable {
    let id: String
    let name: String
    let role: String
    let isSelf: Bool
    let blocked: Bool
    let silencedUntil: String?
    private enum CodingKeys: String, CodingKey { case id, name, role, isSelf = "self", blocked, silencedUntil }
}

struct ChatMemberList: Decodable { let members: [ChatMember] }

struct ChatBlock: Decodable, Hashable, Identifiable {
    let id: String
    let name: String
    let room: String?
    let createdAt: String
}

struct ChatBlockList: Decodable { let blocks: [ChatBlock] }

struct ChatRules: Decodable {
    struct Reason: Decodable, Hashable, Identifiable { let id: String; let label: String }
    let rules: [String]
    let version: String
    let reportReasons: [Reason]
}

struct ChatSearch: Decodable { let messages: [ChatMessage] }

/// One message as the list draws it.
struct ChatLine: Identifiable, Equatable {
    let message: ChatMessage
    /// "Today", "Yesterday" or a date, when this message starts a new day.
    let day: String?
    /// The first unread message from someone else when the chat opened.
    let isNew: Bool
    /// Shows the author's name and time (a new author, a reply, or a gap of over five minutes).
    let startsGroup: Bool
    let time: String
    var id: String { message.id }
}

/// A message on its way to the server: shown at once, retried with the same key.
struct LocalChatMessage: Identifiable, Hashable {
    enum Status: Hashable { case sending, failed }
    let clientId: String
    let body: String
    let replyToId: String?
    var status: Status
    var id: String { clientId }

    static func newKey() -> String {
        "i" + (0..<12).map { _ in String(format: "%02x", UInt8.random(in: 0...255)) }.joined()
    }
}
