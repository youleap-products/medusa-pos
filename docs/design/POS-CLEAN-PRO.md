# Youleap POS — Clean Pro Design Prototype

**Status:** RTL prototype and React Native presentation implementation in an isolated draft branch. The HTML demo remains disconnected. The application UI uses existing Medusa catalog/draft-order hooks and existing checkout route; do not deploy or run against a live terminal.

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

## React Native implementation (approved adaptive design)

- With a viewport at least 1100 × 600 logical pixels, the navigation rail is on the right, the real catalog is center/right and the shared cart is alongside it on the left. Smaller/shorter viewports keep the cart tab and bottom navigation. Grid columns reserve rail and cart width first.
- Catalog uses actual Medusa images, currency and prices, original product-details route and original infinite search/pagination. Scanning uses the existing scan route and exact variant confirmation; no heuristic direct-add bypass.
- The shared `components/pos/CartPanel.tsx` reuses existing draft-order query/mutations, source price breakdown, and original checkout route/enablement. Only the selected products or cart tab mounts it; preserve the root stack modal flow. Visible remove and 48px quantity controls replace swipe-only navigation. Customer is displayed from the source order, not inferred; selection remains in the existing checkout/customer screen.
- Settings tiles use available width rather than the whole screen. Orders, scan, product-details and customer lookup have presentation/localized label updates. Some legacy secondary/error and checkout texts are still English. Full locale, native printer/scanner and payment screens require review.
- Paused queries display an explicit warning, not a claim of offline sales, payment verification or sync. Actual offline queue/encryption/hardware work is separate.
- No new API routes, SDK mutations, payment provider code, checkout code, storage, auth guards, or release settings. SourcePrice has opt-in Hebrew *display* only; English defaults are retained for checkout.

## Critical integration/release gate

PR #31 (and its source #28/#21) is a separate pending payment-recovery/integration candidate. It changes `app/(tabs)/cart.tsx` to read `currentCheckoutRecoveryQuery`, block sale actions pending reconciliation, and route to the previous payment status. This UI branch is based on development, **not** that unapproved PR. The existing cart logic has moved into CartPanel; a future merge/rebase must explicitly transplant the approved recovery query, pending/error states and previous-payment action into CartPanel so both the wide and narrow presentations enforce the same checks. Never resolve a cart conflict by accepting this UI branch wholesale. No live money or device testing. Keep draft pending independently verified integration and Rotem review.

## Verification checklist

- Existing CI on development PRs: Jest and TypeScript with mock provider. Added `utils/catalog/pos-layout.test.ts` covering handheld/tablet, desktop and height/width boundaries.
- Validate Android, desktop Expo Web, and 1024/768 tablet with mock data; check 390×844, 768×1024, 1100×600, 1440×900, keyboard focus and Hebrew labels. Verify no cart duplication during navigation/rotation, existing price and variant tests, empty/error/paused state, remove/cancel confirmation, and recovery handling after the approved recovery integration.
- No merge, release, or deployment until the above review.
