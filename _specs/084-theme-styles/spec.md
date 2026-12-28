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

A theme can also move (the user, 2026-12-26: "i want us to be able to transition fixed colors and support custom non-blocking javascript animted code to run. so we can shift of this fixed green everywhere to the northern lights"). Its colors travel through others and back, and code of its own draws behind the window. Northern lights, made of just those two, is a theme of the app's own, beside Light, Dark and Follow the Mac ("make the northern lights theme a fixed theme in hobkin").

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
  | `shift` | `seconds` for a round and up to 12 `moments`, each a set of the theme's colors |
  | `scene` | `code`, the id of the theme's own JavaScript, with the `width`, `height` and `edge` it covers, its `pace` and `sharpness` |
  | `css` | CSS for named parts, checked (below) |

- Text stays readable, as with the five colors: a color that carries text must reach 4.5 to 1 where it shows (`link` on the background and cards, text on `raised`, `selection` and `onAccent`'s pairs, `codeText` on `codeBackground`, text over each stop of a backdrop gradient); `focus` needs 3 to 1. Status text is mixed readable from the status colors in the window. A refusal says each problem in words, so Hobkin can fix them and run it again.
- Fonts are named: the bundled faces (Space Grotesk, Inter, Geist, DM Sans, Figtree, JetBrains Mono) always draw; any other installed font by its name; the generic families last. A name is letters, digits, spaces and hyphens, never a URL, so nothing downloads. Faces that draw letters as pictures, such as Webdings, are refused: a theme set in one would leave nothing to read. A theme's font replaces the Type setting while the theme is on; Light, Dark and Follow the Mac bring the Type choice back. `type.size` multiplies the user's Text size setting.
- The `css` is real CSS for parts, not raw CSS. A rule is `part[.variant][:state]` selectors, comma separated, and declarations. Parts: `window`, `button` (primary, outline, secondary, ghost, danger, link, icon), `input`, `composer`, `message` (user, Hobkin), `card`, `step` (the boxes of what an agent did), `menu`, `menu-item`, `tooltip`, `dialog`, `switch` (on), `heading`, `label`, `link`, `code` (block, inline), `kbd`. States: hover, active, focus, disabled. Properties: color and background color, gradients, borders, radius, outline, box and text shadow, font family, size, weight and style, small caps, letter spacing, line height, text case and decoration, caret and accent color, padding, minimum height, gap, and a backdrop blur, each within a range. Hobkin parses it and writes it out again from what it understood, so only those declarations ever reach the window. Refused: other selectors, at-rules, `!important`, `url()`, `content`, display, position, visibility, opacity, transforms and filters, anything that could hide, cover, move or relabel what the user reads. A rule that sets a background sets a text color that reads on it.
- Images: `appearance.image` keeps a PNG, JPEG, GIF, WebP or AVIF file the user gave, 8 MB at most, recognized by its bytes, in `client/theme-images/` under a hash of its bytes, and answers its id for `backdrop.image`. Hobkin downloads an image from the web to a file itself first; the host never fetches. The window reads the bytes with `appearance.image-data`, so the window's own policy of no remote images stays. An image no kept theme uses is deleted when nothing has used it for an hour.
- A backdrop pattern's color must keep text readable too, since a fine pattern in a strong color covers most of the background.
- An image backdrop keeps text readable: the window measures the image and veils it in the background color just enough that text and muted text read at 4.5 to 1 over every part of it. `dim` may ask for more veil, never less.
- How see-through the window is stays the user's setting, Background opacity, on every custom theme (the user, 2026-12-26: "custom themes should support transparency, fix this"). The theme's color and what is behind it, a gradient, a pattern, an image or the bundled photo, are one layer that fades once, and cards let it through, as on the built-in themes. Until then an image or the photo kept the window solid, and a gradient faded as a second layer, so at 80% the window was 96% solid.
- Kept themes keep their style, and picking one brings it back. The same colors with another style are another theme. The theme on now is three files in `client/`: `custom.css` (its colors, as before), `custom-style.json` (its style) and `custom-photo`.
- The window keeps the style with its settings, so a restart opens in the theme's fonts and shapes at once; the image fades in once read.
- The code: `shared/protocol/theme-style.ts` holds the style's shape and checks, `theme-values.ts` the fonts, colors and gradients a theme may write, `theme-parts.ts` the part CSS, and `theme-sheet.ts` the stylesheet and the image veil.
- How the window draws it: the style becomes one stylesheet, written by the app from checked values, scoped to the custom theme. The app's own CSS reads three new knobs from its build step: every corner in pixels scales with `--hb-radius-scale`, fully round corners become `--hb-round`, and line widths follow `--hb-line`. Their defaults are today's look.
- Colors that move go round: from the theme's own through each moment and back. The round is worked out once as a list of steps, each about the least an eye can tell apart in OKLab and never more than one a second, and every step is checked as a whole theme, so no color on the way is one text cannot be read on. A theme stays dark or stays light. A step costs the window one pass over its whole page, 11 to 20 ms on 1,700 elements in WebKit, so it waits until no key, press, scroll or drag has come for 0.7 seconds; the step after a wait is only the next one, never a jump. It holds while the window is hidden. Under Still the theme shows its own colors.
- Rules that a theme draws in a color that moves name the variable, so a step sets a few variables on the page's root and writes no stylesheet. `--hb-glow` is the light a part may name, and `color-mix(in srgb, <color> <percent>%, transparent)` fades it.
- A scene is code somebody wrote for a theme, so it runs where it can only draw. The host serves one page for all of them, `/theme-scene`, in a frame that may only run scripts: it has an origin of its own, a policy that lets it reach no address, and none of the user's things. The window sends it the code, and it runs in a worker there, with network, storage, timers and `eval` taken away first. The code is the body of a function that is given a canvas and answers with the one that draws a picture; the worker calls that at the pace, and gives it the time and the theme's colors, eased from one step to the next.
- Nothing a scene does can hold the window up: they share no thread, only messages. One that draws nothing within 12 seconds, or leaves two questions in a row without an answer, as code in an endless loop does, has its page taken away. One the Mac's graphics drop starts again, three times at most. Why it stopped, with the line of its own code, reaches the host, and Hobkin reads it with `appearance.scene-state` after it set the theme. A host that was away is tried again when it is back.
- What a scene draws is what shows, only as strong as text allows. The worker sends a copy of a picture now and then, 64 pixels square, and the window holds the whole scene back just far enough that text and muted text read at 4.5 to 1 over every pixel of it, as it veils an image. It never lets it come back stronger, so it does not breathe.
- A scene makes 24 pictures a second unless its theme says otherwise, and at most 12 once nobody has touched the window for a while: the other endless animations rest then, but the user wants these to go on ("i want the lights to constantly move in a nice pace, naturally like the lights do"). It holds while the window is hidden, and under Still it draws one picture. Each picture costs about 3 ms of processor whatever its size, so pace is what a theme pays for.
- `appearance.scene` keeps a JavaScript file, 64 KB at most, in `client/theme-scenes/` under a hash of what it says, once it reads as JavaScript. As with an image, one no kept theme uses goes after an hour.
- Northern lights is `shared/protocol/northern-lights.ts`: a palette and a style like any custom theme's, whose scene, `host/src/theme-scene/northern-lights.js`, ships with the app. It paints the top 150 px at 15 pictures a second, and the accent, the glow, the focus ring and the selection go from green over teal, blue and violet to pink and back in 90 seconds. The main button stays gold. It is a base theme in every way: `appearance.use` and `themeChoice` take it, and it is not in the list of kept themes.
- Hobkin learns it from `appearance.guide`, a reference with every setting and part and a worked terminal theme; `appearance.set` and the client tool point to it.

## Out of scope

- Raw, unchecked CSS. A theme could then hide or relabel the controls Hobkin asks the user to approve.
- Remote images and web fonts by URL.
- Layout: where panes and screens sit, their sizes, hiding parts.
- Animated effects over the text, such as flicker. What moves is behind it, or is a color of it.
- Sound, pointer or keyboard in a scene.
- A visual theme editor in Settings. Themes are still asked for in words.

## Acceptance

- A1. A theme with a style changes the whole window: a terminal theme shows square corners, the monospace face in text and headings, dashed 1px lines, uppercase bracketed outline buttons, glowing text and scanlines, and its own colors.
- A2. A theme set with only five colors looks as it did before this work, and so do Light, Dark and Follow the Mac.
- A3. A style with an unknown key, a number out of range, an unreadable color, an unsafe font name or CSS outside the parts and properties is refused, and the refusal names each problem.
- A4. Part CSS reaches the window only as Hobkin wrote it out again: `url()`, at-rules, `content`, `display`, `position`, `opacity` and unknown parts are refused, and a background without a readable text color is refused.
- A5. An image file the user names becomes the backdrop, veiled so text reads; SVG, a file that is not an image and one over 8 MB are refused; nothing is fetched from the network.
- A6. Kept themes keep their style: picking one brings it back, a restart keeps it, and the same colors with another style are two themes.
- A7. Hobkin can read `appearance.guide`, and the client tool and `appearance.set` say to.
- A8. The theme's text size multiplies Settings' Text size; its font replaces the Type choice while it is on.
- A9. At the same Background opacity, a custom theme is as see-through as a built-in one, with or without a backdrop, and at 100% it is solid.
- A10. A theme with a `shift` goes through its colors and back in steps nobody sees, none while the user types, presses, scrolls or drags. A color on the way that text cannot be read on is refused, saying where on the way it is.
- A11. A theme with a `scene` shows what its code draws, behind the text, held back only as far as text needs. The code reaches no network, no file and nothing of the window.
- A12. Code that throws, never draws or never returns stops alone: the window keeps its pace, the theme shows without the scene, and Hobkin can read why, with the line.
- A13. Northern lights is a choice in Settings beside Light, Dark and Follow the Mac, survives a restart, and what glows in the app follows its light.
- A14. A theme that moves is held while the window is hidden, and still under Still.

## Proof

- A1. check: in the running app, ask "Build a theme: an old green terminal". The window shows A1's list. Automated: `shared/test/theme-style.test.ts` › "a terminal style draws square, mono, dashed and bracketed"
- A2. `shared/test/theme-style.test.ts` › "no style draws nothing"; `ui/test/css-scale.test.ts` › "the defaults keep every value as it was"
- A3. `shared/test/theme-style.test.ts` › "a style the schema does not take is refused in words", "a style is refused with every problem at once" and "a style that would leave nothing to read is refused"
- A4. `shared/test/theme-style.test.ts` › "part css is rewritten from what was understood" and "part css refuses what could hide, cover, move or relabel"
- A5. `host/test/appearance-images.test.ts`; `shared/test/theme-style.test.ts` › "the veil over an image is just enough for text to read"
- A6. `host/test/appearance-styles.test.ts`
- A7. `host/test/appearance-styles.test.ts` › "Hobkin reads the guide through the client tool"
- A8. `ui/test/css-scale.test.ts`; `shared/test/theme-style.test.ts` › "type knobs"
- A9. `shared/test/theme-style.test.ts` › "how see-through the window is stays the user's choice, whatever is behind it". Check: how solid the Mac's compositor has the empty part of the chat, in a see-through web view with a plain, a gradient and an image theme. At 80% it was 80, 96 and 100% before, and is 80% for all three (2026-12-26); an image theme at 30, 95 and 100% shows just that.
- A10. `shared/test/theme-shift.test.ts`; `ui/test/theme-shift.test.ts`. Check (2026-12-26, WebKit, Northern lights, 1,700 elements): 44 steps in 90 s, each changing 4 of its 23 variables.
- A11. `shared/test/theme-scene.test.ts`; `host/test/theme-scene.test.ts`; `host/test/appearance-scenes.test.ts`; `ui/test/theme-scene.test.ts`. Check (2026-12-26, WebKit): code that asked for the network, a socket, another worker, storage, the page above it, a timer and `eval` got none of them.
- A12. `ui/test/theme-scene-life.test.ts`; the model below. Check (2026-12-26, WebKit): an endless loop used a whole core until its page was taken away, and the window meanwhile drew 538 frames in 9 seconds, one of them late, against 539 without it; an error in the drawing came back as "(line 5)", the line of the theme's own file. The whole window with six agents took, as a share of one core: in use 27.0% with Northern lights, 25.4% with a moving picture as backdrop and 23.1 to 23.8% with Dark; at rest 8.7%, 3.4% and 0.6%.
- A13. `ui/test/theme-northern-lights.test.ts`; `ui/test/settings-theme-active.test.ts`; `host/test/theme-scene.test.ts`. Check: press it in Settings.
- A14. `ui/test/theme-shift.test.ts` and `ui/test/theme-scene.test.ts`.

### The life of a scene (A11, A12, A14)

Model: `_specs/tla/theme/ThemeScene.tla`; TLC configuration: `_specs/tla/theme/ThemeScene.cfg`. It is `ui/src/app/theme-scene-life.ts` beside a page that may say anything at any time or hang at any moment. It holds that there is a page exactly while the scene lives, never two; that what a page that is gone still says changes nothing; that a scene that holds is not counted against; and that one that hangs while it moves is taken away. The messages, the frame and the clock around it are the tests'.

## Steps

- [x] S1 (A1, A2, A3, A4, A5, A6, A7, A8). This spec.
- [x] S2 (A3, A4, A5). Shared: the schema and checks, part CSS, the stylesheet and the image veil.
- [x] S3 (A5, A6, A7). Host: style and images in `Appearance`, its files and kept themes; `appearance.set` style, `appearance.image`, `appearance.image-data`, `appearance.guide`; the client tool's words.
- [x] S4 (A1, A2, A8). Window: the stylesheet, the image, the settings it keeps; build-step knobs for corners and lines; parts marked on buttons, composer, messages and cards; Settings' words.
- [ ] S5 (A1). Ship to main, restart the host, and check a terminal theme in the running app.
- [x] S6 (A9). Shared and window: every custom theme follows Background opacity, its color and its backdrop as one layer.
- [x] S7 (A10, A11, A12, A13, A14). Colors that move, scenes, and Northern lights as a theme of the app's own.
