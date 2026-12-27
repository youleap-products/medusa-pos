# Youleap POS — Clean Pro Design Prototype

**Status:** UI-only interactive prototype; no payment, inventory, terminal, or production API calls.

## Goal
A calm, professional, RTL-first point-of-sale experience for desktop counters and touch terminals. One screen for finding items, managing the basket, and seeing the next safe action. Keep checkout correctness separate from the presentation layer.

## UI principles
- Visible basket at all times on wide screens; on narrow screens use a clearly labeled cart tab.
- Search and barcode scan are primary entry points; categories and products are secondary.
- Strong typographic hierarchy: product name, quantity, price, cart total.
- Comfortable touch targets (44–48 px minimum), keyboard and scanner operability, visible focus state.
- Destructive actions are secondary, confirmed, and never co-located with the main payment action.
- Hebrew RTL labels, localized ₪ prices, accessible contrast, empty/loading/error states.
- Offline connection state must be explicit. A UI indicator must never imply payments or orders are synchronized without verified backend state.

## Design tokens
| Token | Value |
|---|---|
| Canvas | #F6F8FB |
| Surface | #FFFFFF |
| Text | #18212F |
| Muted text | #697586 |
| Border | #E6EBF1 |
| Primary | #2663EB |
| Primary hover | #1D4ED8 |
| Success | #087F5B |
| Warning | #B45309 |
| Danger | #B42318 |
| Radius | 12–16 px |
| Control height | 48 px |
| Spacing scale | 4 / 8 / 12 / 16 / 24 / 32 |

## Prototype
Open [interactive UI prototype](./prototype/index.html). It is a self-contained HTML/CSS/JS mock running entirely in the browser with sample data. You can search, filter categories, add products, change quantity, and clear the mock basket. Checkout only displays a demo notice and does not issue a charge.

## Suggested implementation mapping
- `app/(tabs)/products.tsx`: search/catalog, responsive product cards.
- `app/(tabs)/cart.tsx`: coherent basket, line controls and source-of-truth totals.
- `app/(tabs)/_layout.tsx`: RTL Hebrew navigation and desktop/touch layout.
- `app/checkout/[draftOrderId].tsx`: keep current guarded payment and reconciliation logic; apply style only after independent review.
- `components/ui/`: build shared primitives with design tokens.

**No merging into development** until review against the checkout safety PRs. This prototype is intentionally disconnected from payment, fiscal, inventory and hardware workflows.
