# Building a theme

A theme is five colors and, if it needs more, a `style`: everything else about how the app looks. Set it with `appearance.set`, passing `palette`, `style`, a `name`, and `asked`, the user's own words for it. Every value is checked. A refusal lists each problem in words: fix them all and run it again.

## The five colors

`palette` holds `background`, `surface` (cards), `text`, `muted` (secondary text) and `accent`, each #rrggbb. Text and muted text must read at 4.5 to 1 on the background and on cards.

## The style

Every section and every key is optional. Leave out what should stay as the app draws it.

- `colors`: `border` (quiet lines), `borderStrong` (inputs, outline buttons), `raised` (chips, secondary buttons, hovers; text and muted text must read on it), `link`, `focus` (3 to 1 on the background and cards), `selection` (text must read on it), `onAccent` (text on the accent), `ok`, `warn`, `bad`, `codeBackground` with `codeText`, `shadow` (hard shadows) and `glow`.
- `type`: `font` (reading text), `headingFont` (headings, labels, buttons, the wordmark) and `codeFont`, each up to four names, comma separated, generic family last. Bundled, so always there: Space Grotesk, Inter, Geist, DM Sans, Figtree, JetBrains Mono. On a Mac also Menlo, Monaco, `ui-monospace` (SF Mono), `ui-serif` (New York), `ui-rounded` (SF Pro Rounded), Courier New, Andale Mono, Georgia, Times New Roman, Palatino, Baskerville, Didot, Futura, Avenir Next, Helvetica Neue, Gill Sans, Optima, American Typewriter, Chalkboard SE, Marker Felt, Copperplate. Any other installed font by its name. Then `size` 0.8 to 1.5 (a scale over the user's own Text size), `weight` 300 to 700, `headingWeight` 300 to 900, `leading` 1.1 to 2, `tracking` −0.05 to 0.2 em, `headingTracking` −0.08 to 0.3 em, and `headingCase` and `labelCase`: none, uppercase, lowercase or capitalize. For a theme set in one face, give `font`, `headingFont` and `codeFont` all three.
- `shape`: `radius` 0 to 32 px (cards and panels; every corner in the app scales with it), `round` 0 to 999 px (what pills, chips, dots and round buttons become; 0 squares them), `line` 0 to 4 px, `lineStyle` (solid, dashed, dotted, double) and `density` 0.75 to 1.25.
- `buttons`: `fill` (solid, outline, soft, ghost; outline and ghost fill in the accent on hover), `round` 0 to 999 px, `line` 0 to 4 px, `case`, `weight` 300 to 900, `tracking` −0.05 to 0.3 em, `font`, `shadow` (none, soft, hard, glow) and `brackets` (true frames text buttons as [ Send ]).
- `depth`: `shadow` of cards, menus and popovers (none, soft, deep, hard, glow) and `glow` 0 to 1 around text.
- `effects`: `scanlines`, `vignette` and `noise`, each 0 to 1. Subtle reads best: 0.2 to 0.5.
- `backdrop`: a `gradient` (one CSS gradient of #rrggbb colors; text and muted text must read on each), a `pattern` (none, grid, dots, lines, diagonal) with `patternColor` (#rrggbb or #rrggbbaa) and `patternSize` 2 to 64 px, and an `image` (an id from `appearance.image`) with `fit` (cover, contain, tile), `position` (center, top, bottom, left, right, top left, top right, bottom left, bottom right), `size` 5 to 100 (percent of the window's height, for contain and tile), `dim` 0 to 0.95 and `blur` 0 to 40 px. They stack: pattern over image over gradient.
- `css`: CSS for named parts, below.

## Images

Only an image the user gave. Keep it first: `appearance.image` with its path answers an `id`, which goes in `backdrop.image`. For an image from a link, download it to a file first; for a HEIC photo, convert it with `sips -s format jpeg photo.heic --out photo.jpg`. The window veils the image in the background color just enough that text reads over every part of it, and `dim` adds more. How see-through the window and its cards are stays the user's Background opacity setting, on every theme. An image no theme uses is deleted an hour after it was kept.

## CSS for parts

`style.css` is CSS limited to named parts, so a theme changes how things look and never hides, covers, moves or relabels them. A rule is one or more selectors, comma separated, each `part`, `part.variant`, `part:state` or `part.variant:state`, then its declarations. It comes after the rest of the style, so it wins where both set the same thing.

Parts:

{{parts}}

States: hover, active, focus, disabled.

Properties: {{properties}}.

Colors are #rrggbb (also #rrggbbaa for lines, shadows and decorations), `transparent`, or a theme color such as `var(--hb-accent)`, `var(--hb-text)`, `var(--hb-muted)`, `var(--hb-surface)`, `var(--hb-bg)` or `var(--hb-on-accent)`. Sizes have ranges, and a refusal names them.

A rule that sets `background-color` or a gradient `background-image` must set `color`, and that color must read on it at 4.5 to 1. A `color` alone must read on the background and on cards. Not allowed: other selectors or combinators, at-rules, `!important`, `url()`, `content`, display, position, visibility, opacity, transforms and filters.

## A worked example: an old green terminal

```json
{
  "name": "Green Screen",
  "asked": "an old green terminal",
  "palette": { "background": "#050805", "surface": "#0a110a", "text": "#7dff9a", "muted": "#4fbf6a", "accent": "#33ff66" },
  "style": {
    "colors": { "border": "#1f5f2c", "borderStrong": "#33ff66", "selection": "#1f5f2c", "glow": "#33ff66" },
    "type": { "font": "JetBrains Mono, monospace", "headingFont": "JetBrains Mono", "codeFont": "JetBrains Mono", "headingCase": "uppercase", "labelCase": "uppercase", "tracking": 0.02 },
    "shape": { "radius": 0, "round": 0, "line": 1, "lineStyle": "dashed" },
    "buttons": { "fill": "outline", "case": "uppercase", "brackets": true },
    "depth": { "shadow": "none", "glow": 0.5 },
    "effects": { "scanlines": 0.4, "vignette": 0.35 },
    "css": "message.user { background-color: #0a110a; color: #7dff9a; border: 1px dashed #1f5f2c }\nbutton.primary:hover { background-color: #33ff66; color: #000000 }"
  }
}
```

More starting points: paper and ink (a serif `font`, `radius` 2, `depth.shadow` hard, `buttons.shadow` hard, `colors.shadow` in the text color); glass (a `backdrop.gradient`, `depth.shadow` deep, `card { backdrop-filter: blur(12px) }`); a photo of the user's own behind everything (`backdrop.image`, `blur` 8).
