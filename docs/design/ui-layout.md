# UI Layout Map

Reference for fixed-position panels, toasts, and overlays. Check this map before placing another persistent element so it does not collide with an existing game-screen control.

## Zone grid

```text
┌─────────────────────────────────────────────────────────┐
│  [TL] top-6 left-6                                      │
│  Challenge objectives (Challenges only)                 │
│  Sandbox live HUD (Sandbox only), top-28 left-6          │
│                                                         │
│                  [CENTER]                               │
│              right-6 top-1/2 -translate-y-1/2           │
│              Inspector (service / connection panel)     │
│              w-64 - all game screens                    │
│                                                         │
│  [LT] top-28 left-6         [BL] bottom-6 left-6        │
│  Tutorial step panel         Palette - all game screens │
│  (Tutorial only)             w-auto                      │
│                                                         │
│                             [BR-inner] bottom-4 right-4 │
│                             Settings button - all       │
│                             screens, 36×36px, z-50       │
└─────────────────────────────────────────────────────────┘
```

## Element registry

| Element | Selector or owner | Position | z-index | Width | Screens |
|---------|-------------------|----------|---------|-------|---------|
| Palette | `app-service-palette` | `bottom-6 left-6` | 50 | w-56 (224px), two-column tiles | Tutorial, Sandbox, Challenges |
| Inspector | `app-service-inspector` | `right-6 top-1/2 -translate-y-1/2` | 50 | w-64 (256px) | Tutorial, Sandbox, Challenges |
| Sandbox live metrics | `sandbox-page.component.ts` | `top-28 left-6` | 40 | w-56 (224px) | Sandbox (the Shared board panel sits at its top when a link opened the page) |
| Settings button | `app-settings` via `app.ts` | `bottom-4 right-4` | 50 | 36px | All screens |
| Tutorial step panel | `tutorial-page.component.html` | `top-28 left-6` | 50 | w-72 (288px) | Tutorial |
| Challenges objectives | `challenge-page.component.html` | `top-6 left-6` | 50 | w-64 (256px) | Challenges |
| Personal best | `challenge-page.component.html` header | in the header row, before the speed button | none | auto | Challenges, build phase |
| Star toasts | `challenge-page.component.html` | `bottom-6 right-72` | 90 | dynamic | Challenges |
| Tutorial celebration | `tutorial-page.component.html` | `inset-0` | 100 | full screen | Tutorial |
| Challenge briefing | `challenge-page.component.html` | `inset-0` | 100 | full screen | Challenges |
| Challenge results | `challenge-page.component.html`, `run-report.component.ts` | `inset-0` | 100 | full screen | Challenges |
| Settings overlay | `settings.component.ts` | `inset-0` | 200 | full screen | All screens |

## Placement rules

- Top-left is shared by Challenge objectives at `top-6 left-6` and Sandbox metrics at `top-28 left-6`.
- The Tutorial step panel sits at `top-28 left-6`, under the page header, so it never jumps as step heights change. The tutorial has no Sandbox HUD or challenge objectives, so the spot is free.
- Top-right is free for transient content; avoid persistent panels there.
- Right-center is reserved for the inspector.
- Bottom-left is reserved for the service palette.
- Bottom-right is reserved for the Settings button.
- Toasts use `bottom-6 right-72` to clear the inspector and stack upward.
- Full-screen overlays use `inset-0` and at least `z-[100]`. Settings uses `z-[200]`.

## Board clearance for challenge levels

The challenge page, the Sandbox, and the editor centre the board in the space right of their fixed left panels (`justify-center-safe` with `pl-64` on challenges, `pl-56` in the Sandbox and the editor). The page padding plus that offset puts the board's left edge just past the panels, so from 1280px wide the panels never cover the board, at any window height (checked down to 600px tall). Narrower windows scroll sideways instead.

The rules below are a second line of defence for windows narrower than 1280px, where the board slides back under the panels. Every level places its Origin at column 0, row 6, so both panels stay clear of that spot when they overlap the board's first columns:

- The objectives panel must end above row 6 (about 380px from the top). It keeps each requirement and star rule to one line for this reason; the Launch Day panel, with two requirements, is the tallest at about 345px.
- The palette must start below row 6 (about 490px from the top). A five-service palette starts at about 518px.
- Nothing else goes in the objectives panel. The personal best lives in the page header for this reason, and the layout test runs every level with a saved best.

`e2e/layout.e2e.ts` enforces both on every level and in the Sandbox, so run `bun run e2e` after adding a requirement, a palette service, or a pre-placed service in columns 0 to 2.

Custom levels keep the same rule: the editor requires the Origin at column 0, row 6, other starting services from column 3, and at most six placeable types (three palette rows). The editor itself offers all seven types, a fourth palette row, which the board offset keeps clear. The layout test checks the tallest custom level (six types and every rule).

The tutorial step panel is wider (288px) and covers columns 0 to 3, so the tutorial board starts at column 4. `e2e/tutorial.e2e.ts` checks at every step that the panel clears the header, the palette, and every service. Step 6 (scoring) is the tallest; keep its copy short.

## z-index ladder

| Layer | Value | Usage |
|-------|-------|-------|
| Panels | 50 | Persistent panels |
| Toasts | 90 | Star toasts |
| Overlays | 100 | Tutorial celebration, challenge briefing, and results |
| Settings modal | 200 | Settings overlay |
