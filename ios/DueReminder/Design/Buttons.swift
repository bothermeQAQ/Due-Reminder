import SwiftUI

/// The web's button variants (src/components/ui/button-class.ts) at touch size.
struct DRButtonStyle: ButtonStyle {
    enum Variant { case primary, secondary, quiet, danger }
    var variant: Variant = .secondary
    var full = false
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.drTask.weight(.semibold))
            .padding(.horizontal, 16)
            .frame(minHeight: 44)
            .frame(maxWidth: full ? .infinity : nil)
            .foregroundStyle(foreground)
            .background(background(pressed: configuration.isPressed), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay {
                if variant == .danger { RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(DR.lineStrong, lineWidth: 1) }
            }
            .opacity(enabled ? 1 : 0.5)
            .scaleEffect(configuration.isPressed ? 0.98 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }

    private var foreground: Color {
        switch variant {
        case .primary: DR.actionInk
        case .secondary: DR.ink
        case .quiet: DR.accentText
        case .danger: DR.danger
        }
    }

    private func background(pressed: Bool) -> Color {
        switch variant {
        case .primary: pressed ? DR.actionWash.opacity(0.8) : DR.actionWash
        case .secondary: pressed ? DR.surface2 : DR.button
        case .quiet: pressed ? DR.accentSoft : .clear
        case .danger: pressed ? DR.dangerSoft : DR.surface
        }
    }
}

extension ButtonStyle where Self == DRButtonStyle {
    static var drPrimary: DRButtonStyle { DRButtonStyle(variant: .primary) }
    static var drSecondary: DRButtonStyle { DRButtonStyle(variant: .secondary) }
    static var drQuiet: DRButtonStyle { DRButtonStyle(variant: .quiet) }
    static func dr(_ variant: DRButtonStyle.Variant, full: Bool = false) -> DRButtonStyle { DRButtonStyle(variant: variant, full: full) }
}

/// Text fields drawn like the web inputs.
struct DRFieldStyle: TextFieldStyle {
    func _body(configuration: TextField<Self._Label>) -> some View {
        configuration
            .font(.drBody)
            .padding(.horizontal, 12)
            .frame(minHeight: 46)
            .background(DR.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(DR.lineStrong.opacity(0.55), lineWidth: 1))
    }
}

extension TextFieldStyle where Self == DRFieldStyle {
    static var dr: DRFieldStyle { DRFieldStyle() }
}
