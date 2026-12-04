import SwiftUI
import UIKit

/// The web app's color tokens (src/app/globals.css), light and dark.
enum DR {
    static let bg = dyn(0xFFFFFF, 0x191B22)
    static let sidebar = dyn(0xF4F9FA, 0x202731)
    static let surface = dyn(0xFFFFFF, 0x242731)
    static let surface2 = dyn(0xEFF5F6, 0x29323B)
    static let line = Color(UIColor { $0.userInterfaceStyle == .dark ? UIColor(white: 0.957, alpha: 0.09) : UIColor(red: 24 / 255, green: 24 / 255, blue: 27 / 255, alpha: 0.07) })
    static let lineStrong = dyn(0x818898, 0x81899A)
    static let ink = dyn(0x282A38, 0xF0F1F7)
    static let ink2 = dyn(0x515667, 0xC7CBD9)
    static let ink3 = dyn(0x5E6576, 0xADB4C7)
    static let accent = dyn(0x386A78, 0xA5DDE0)
    static let accentSoft = dyn(0xDDF4F3, 0x253E46)
    static let accentText = dyn(0x356675, 0xA2D9DE)
    static let accentInk = dyn(0xFFFFFF, 0x183B46)
    static let actionWash = dyn(0xB2E4E5, 0xA5DDE0)
    static let actionInk = dyn(0x1F454F, 0x183B46)
    static let button = dyn(0xEEF6F6, 0x2B353F)
    static let danger = dyn(0x943E58, 0xF5A9B8)
    static let dangerSoft = dyn(0xF9E4E9, 0x432D38)
    static let warn = dyn(0x895274, 0xEDBAD7)
    static let warnSoft = dyn(0xFBE8F1, 0x453244)
    static let exam = dyn(0x6C5688, 0xD2BEE9)
    static let examSoft = dyn(0xF1E9F9, 0x3B304A)
    static let leaf = dyn(0x3E6D6C, 0xADDBD0)
    static let leafSoft = dyn(0xE1F3F0, 0x253D39)
    static let leafInk = dyn(0xFFFFFF, 0x20352F)
    static let brandInk = dyn(0x965D7F, 0xEFB8D4)

    /// Course pigments (src/lib/course-colors.ts) and their quiet surfaces.
    static let pigments: [UInt32] = [0x7DA2BF, 0x7FAFA4, 0xCD8DAF, 0xA594C2, 0xC39C92, 0x72B6C1]
    private static let surfaces: [(UInt32, UInt32)] = [(0xE0EDF9, 0x2B3B50), (0xDEF2EA, 0x283F39), (0xFAE2EF, 0x493248), (0xF0E7FA, 0x3A324C), (0xF9E9E3, 0x463636), (0xD9F3F3, 0x233F46)]
    private static let previous: [String: Int] = [
        "#758bad": 0, "#789b91": 1, "#ac869f": 2, "#9188ac": 3, "#a39376": 4, "#759aa6": 5,
        "#2563a6": 0, "#247a57": 1, "#925b82": 2, "#6d589b": 3, "#887036": 4, "#2b7a84": 5,
        "#4a6fa5": 0, "#3f735e": 1, "#c45b3e": 2, "#7b5e8a": 3, "#b37d2b": 4, "#367580": 5,
        "#529aff": 0, "#3d6e9e": 0, "#ff985e": 2, "#b4552d": 2,
        "#2dc8bc": 5, "#2f7f7a": 5, "#e2ac3e": 4, "#8f6b1d": 4,
        "#c982dc": 3, "#8a4f7d": 3, "#8bbe58": 1, "#5c7a2e": 1,
        "#ef7094": 2, "#a6435a": 2, "#7a84c9": 0, "#55697f": 0,
        "#e8a078": 4, "#9a5b34": 4, "#9e85de": 3, "#6b5a8e": 3,
        "#4dbb83": 1, "#3f7f55": 1, "#969faa": 5, "#776a5f": 5,
    ]

    private static func pigmentIndex(_ hex: String?) -> Int? {
        guard let hex = hex?.lowercased() else { return nil }
        if let i = previous[hex] { return i }
        return pigments.firstIndex { String(format: "#%06x", $0) == hex }
    }

    static let pigmentNames = ["Mist blue", "Sea glass", "Blossom pink", "Wisteria", "Tea rose", "Aqua"]
    static func pigmentName(_ p: UInt32) -> String { pigments.firstIndex(of: p).map { pigmentNames[$0] } ?? "Colour" }
    /// Whether a course colour (old palettes included) is this pigment.
    static func isPigment(_ hex: String?, _ p: UInt32) -> Bool { pigmentIndex(hex).map { pigments[$0] == p } ?? false }

    static func course(_ hex: String?) -> Color {
        guard let hex else { return lineStrong }
        if let i = pigmentIndex(hex) { return Color(hex: pigments[i]) }
        return Color(hexString: hex) ?? lineStrong
    }

    static func courseSurface(_ hex: String?) -> Color {
        guard let i = pigmentIndex(hex) else { return surface2 }
        return dyn(surfaces[i].0, surfaces[i].1)
    }

    private static func dyn(_ light: UInt32, _ dark: UInt32) -> Color {
        Color(UIColor { $0.userInterfaceStyle == .dark ? UIColor(hex: dark) : UIColor(hex: light) })
    }
}

extension UIColor {
    convenience init(hex: UInt32) {
        self.init(red: CGFloat((hex >> 16) & 0xFF) / 255, green: CGFloat((hex >> 8) & 0xFF) / 255, blue: CGFloat(hex & 0xFF) / 255, alpha: 1)
    }
}

extension Color {
    init(hex: UInt32) { self.init(UIColor(hex: hex)) }

    init?(hexString: String) {
        let s = hexString.trimmingCharacters(in: CharacterSet(charactersIn: "#"))
        guard s.count == 6, let v = UInt32(s, radix: 16) else { return nil }
        self.init(hex: v)
    }
}

extension Font {
    static let drTitle = Font.custom("DMSans-Semibold", size: 30, relativeTo: .title)
    static let drHeading = Font.custom("DMSans-Semibold", size: 14, relativeTo: .subheadline)
    static let drTask = Font.custom("DMSans-Medium", size: 16, relativeTo: .body)
    static let drBody = Font.custom("DMSans-Regular", size: 16, relativeTo: .body)
    static let drSmall = Font.custom("DMSans-Regular", size: 14, relativeTo: .subheadline)
    static let drMeta = Font.custom("DMSans-Regular", size: 13, relativeTo: .footnote)
}
