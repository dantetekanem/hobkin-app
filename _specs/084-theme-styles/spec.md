---
{
  "id": "084-theme-styles",
  "title": "Themes beyond colors",
  "kind": "work",
  "status": "doing",
  "depends": ["020-settings"],
  "updated": "2026-12-26"
}
---
# Themes beyond colors

## Outcome

"Build a theme" makes a whole look, not five colors. A theme can set fonts, text size, weight, spacing and case; how round corners are; how thick and what style lines are; how buttons look; shadows and glow; screen effects such as scanlines; a backdrop of a gradient, a pattern or the user's own image; and finer CSS for named parts of the app such as buttons, inputs, cards, menus and chat messages. Asking "Build a theme: an old green terminal" gives square corners, a monospace face everywhere, thin green lines, uppercase bracketed buttons, glowing text and scanlines. Every value is checked before it reaches the window, so a theme still cannot hide text, relabel or move controls, or load anything from the network (the user, 2026-11-30: "if I want a terminal theme, I should have, sizes, borders, not just colors. image support, buttons, much much more").

## Decisions

- A theme is still its five colors, plus an optional `style` that `appearance.set` takes. A theme without a style looks exactly as it did. The style's shape, ranges and checks live in one place, `shared/protocol/theme-style.ts`, used by the host to refuse and by the window to draw.
- The style's sections:

  | Section | What it sets |
  | --- | --- |
  | `colors` | Lines (`border`, `borderStrong`), `raised` surfaces, `link`, `focus`, `selection`, `onAccent`, status `ok`, `warn`, `bad`, `codeBackground` and `codeText`, and `glow` |
  | `type` | `font`, `headingFont`, `codeFont`; `size` (a scale over the user's own text size), `weight`, `headingWeight`, `leading`, `tracking`, `headingTracking`, `headingCase`, `labelCase` |
  | `shape` | `radius` of cards and panels, `round` (what pills, chips and dots become), `line` width, `lineStyle`, `density` of spacing |
  | `buttons` | `fill` (solid, outline, soft, ghost), `round`, `line`, `case`, `weight`, `tracking`, `font`, `shadow`, `brackets` |
  | `depth` | `shadow` of panels and popovers (none, soft, deep, hard, glow) and `glow` of text |
  | `effects` | `scanlines`, `vignette`, `noise` |
  | `backdrop` | a `gradient`, a `pattern` with its color and size, or an `image` with its `fit`, `position`, `size`, `dim` and `blur` |
  | `css` | CSS for named parts, checked (below) |

- Text stays readable, as with the five colors: a color that carries text must reach 4.5 to 1 where it shows (`link` on the background and cards, text on `raised`, `selection` and `onAccent`'s pairs, `codeText` on `codeBackground`, text over each stop of a backdrop gradient); `focus` needs 3 to 1. Status text is mixed readable from the status colors in the window. A refusal says each problem in words, so hobkin can fix them and run it again.
- Fonts are named: the bundled faces (Space Grotesk, Inter, Geist, DM Sans, Figtree, JetBrains Mono) always draw; any other installed font by its name; the generic families last. A name is letters, digits, spaces and hyphens, never a URL, so nothing downloads. Faces that draw letters as pictures, such as Webdings, are refused: a theme set in one would leave nothing to read. A theme's font replaces the Type setting while the theme is on; Light, Dark and Follow the Mac bring the Type choice back. `type.size` multiplies the user's Text size setting.
- The `css` is real CSS for parts, not raw CSS. A rule is `part[.variant][:state]` selectors, comma separated, and declarations. Parts: `window`, `button` (primary, outline, secondary, ghost, danger, link, icon), `input`, `composer`, `message` (user, hobkin), `card`, `menu`, `menu-item`, `tooltip`, `dialog`, `switch` (on), `heading`, `label`, `link`, `code` (block, inline), `kbd`. States: hover, active, focus, disabled. Properties: color and background color, gradients, borders, radius, outline, box and text shadow, font family, size, weight and style, small caps, letter spacing, line height, text case and decoration, caret and accent color, padding, minimum height, gap, and a backdrop blur, each within a range. hobkin parses it and writes it out again from what it understood, so only those declarations ever reach the window. Refused: other selectors, at-rules, `!important`, `url()`, `content`, display, position, visibility, opacity, transforms and filters, anything that could hide, cover, move or relabel what the user reads. A rule that sets a background sets a text color that reads on it.
- Images: `appearance.image` keeps a PNG, JPEG, GIF, WebP or AVIF file the user gave, 8 MB at most, recognized by its bytes, in `client/theme-images/` under a hash of its bytes, and answers its id for `backdrop.image`. hobkin downloads an image from the web to a file itself first; the host never fetches. The window reads the bytes with `appearance.image-data`, so the window's own policy of no remote images stays. An image no kept theme uses is deleted when nothing has used it for an hour.
- A backdrop pattern's color must keep text readable too, since a fine pattern in a strong color covers most of the background.
- An image backdrop keeps text readable: the window measures the image and veils it in the background color just enough that text and muted text read at 4.5 to 1 over every part of it. `dim` may ask for more veil, never less.
- How see-through the window is stays the user's setting, Background opacity, on every custom theme (the user, 2026-12-26: "custom themes should support transparency, fix this"). The theme's color and what is behind it, a gradient, a pattern, an image or the bundled photo, are one layer that fades once, and cards let it through, as on the built-in themes. Until then an image or the photo kept the window solid, and a gradient faded as a second layer, so at 80% the window was 96% solid.
- Kept themes keep their style, and picking one brings it back. The same colors with another style are another theme. The theme on now is three files in `client/`: `custom.css` (its colors, as before), `custom-style.json` (its style) and `custom-photo`.
- The window keeps the style with its settings, so a restart opens in the theme's fonts and shapes at once; the image fades in once read.
- The code: `shared/protocol/theme-style.ts` holds the style's shape and checks, `theme-values.ts` the fonts, colors and gradients a theme may write, `theme-parts.ts` the part CSS, and `theme-sheet.ts` the stylesheet and the image veil.
- How the window draws it: the style becomes one stylesheet, written by the app from checked values, scoped to the custom theme. The app's own CSS reads three new knobs from its build step: every corner in pixels scales with `--hb-radius-scale`, fully round corners become `--hb-round`, and line widths follow `--hb-line`. Their defaults are today's look.
- hobkin learns it from `appearance.guide`, a reference with every setting and part and a worked terminal theme; `appearance.set` and the client tool point to it.

## Out of scope

- Raw, unchecked CSS. A theme could then hide or relabel the controls hobkin asks the user to approve.
- Remote images and web fonts by URL.
- Layout: where panes and screens sit, their sizes, hiding parts.
- Animated effects such as flicker.
- A visual theme editor in Settings. Themes are still asked for in words.

## Acceptance

- A1. A theme with a style changes the whole window: a terminal theme shows square corners, the monospace face in text and headings, dashed 1px lines, uppercase bracketed outline buttons, glowing text and scanlines, and its own colors.
- A2. A theme set with only five colors looks as it did before this work, and so do Light, Dark and Follow the Mac.
- A3. A style with an unknown key, a number out of range, an unreadable color, an unsafe font name or CSS outside the parts and properties is refused, and the refusal names each problem.
- A4. Part CSS reaches the window only as hobkin wrote it out again: `url()`, at-rules, `content`, `display`, `position`, `opacity` and unknown parts are refused, and a background without a readable text color is refused.
- A5. An image file the user names becomes the backdrop, veiled so text reads; SVG, a file that is not an image and one over 8 MB are refused; nothing is fetched from the network.
- A6. Kept themes keep their style: picking one brings it back, a restart keeps it, and the same colors with another style are two themes.
- A7. hobkin can read `appearance.guide`, and the client tool and `appearance.set` say to.
- A8. The theme's text size multiplies Settings' Text size; its font replaces the Type choice while it is on.
- A9. At the same Background opacity, a custom theme is as see-through as a built-in one, with or without a backdrop, and at 100% it is solid.

## Proof

- A1. check: in the running app, ask "Build a theme: an old green terminal". The window shows A1's list. Automated: `shared/test/theme-style.test.ts` › "a terminal style draws square, mono, dashed and bracketed"
- A2. `shared/test/theme-style.test.ts` › "no style draws nothing"; `ui/test/css-scale.test.ts` › "the defaults keep every value as it was"
- A3. `shared/test/theme-style.test.ts` › "a style the schema does not take is refused in words", "a style is refused with every problem at once" and "a style that would leave nothing to read is refused"
- A4. `shared/test/theme-style.test.ts` › "part css is rewritten from what was understood" and "part css refuses what could hide, cover, move or relabel"
- A5. `host/test/appearance-images.test.ts`; `shared/test/theme-style.test.ts` › "the veil over an image is just enough for text to read"
- A6. `host/test/appearance-styles.test.ts`
- A7. `host/test/appearance-styles.test.ts` › "hobkin reads the guide through the client tool"
- A8. `ui/test/css-scale.test.ts`; `shared/test/theme-style.test.ts` › "type knobs"
- A9. `shared/test/theme-style.test.ts` › "how see-through the window is stays the user's choice, whatever is behind it". Check: how solid the Mac's compositor has the empty part of the chat, in a see-through web view with a plain, a gradient and an image theme. At 80% it was 80, 96 and 100% before, and is 80% for all three (2026-12-26); an image theme at 30, 95 and 100% shows just that.

## Steps

- [x] S1 (A1, A2, A3, A4, A5, A6, A7, A8). This spec.
- [x] S2 (A3, A4, A5). Shared: the schema and checks, part CSS, the stylesheet and the image veil.
- [x] S3 (A5, A6, A7). Host: style and images in `Appearance`, its files and kept themes; `appearance.set` style, `appearance.image`, `appearance.image-data`, `appearance.guide`; the client tool's words.
- [x] S4 (A1, A2, A8). Window: the stylesheet, the image, the settings it keeps; build-step knobs for corners and lines; parts marked on buttons, composer, messages and cards; Settings' words.
- [ ] S5 (A1). Ship to main, restart the host, and check a terminal theme in the running app.
- [x] S6 (A9). Shared and window: every custom theme follows Background opacity, its color and its backdrop as one layer.
