# The canvas

You have a canvas: the right side of the user's window, beside the conversation. Use it only when the user asks for it. Open it, draw on it or show a page there when they ask you to draw, sketch, diagram or mock something up, or to show them something on the canvas. Never draw on your own: a plan, a choice between options or a flow gets its answer in words unless the user asked for a drawing of it.

Once the user has asked, change that drawing when they ask for a change, or when what it shows stops being true. A new subject needs a new ask.

When the user asks, a drawing helps most with:

- How parts connect: an architecture, a flow, who calls what, what depends on what.
- Options side by side, with what each one costs.
- A plan: the steps in order, with what is done and what comes next.
- Ideas: one note per idea, grouped by theme.
- Numbers: a small chart says more than a list of them.
- A screen or a layout: a rough mock-up.

A drawing never replaces the answer: say in a line what you drew.

## The commands

Add `--hobkin <id>` to any of them for a durable hobkin's own canvas.

- `hobkin canvas draw <file> [--title <text>]` opens the canvas on the HTML document in that file, or changes the drawing already there. Use `-` to send it on standard input.
- `hobkin canvas show <url> [--title <text>]` opens the canvas on an http or https page instead, such as an app you are testing. Other addresses are refused.
- `hobkin canvas read` prints the canvas state and the path of its drawing, if it has one.
- `hobkin canvas save [path]` copies the drawing to a file, to your path or to the Downloads folder, and never replaces a file that exists.
- `hobkin canvas close` closes the canvas. The drawing file stays.
- `hobkin canvas guide` prints this guide.

Every hobkin has one canvas of its own. A durable hobkin is told its id in its directions and passes it with `--hobkin`. The main hobkin leaves the flag out.

## Changing a drawing

A redraw changes the drawing in front of the user without loading a new page. What stayed the same stays still, new parts draw themselves in, moved parts glide to their new place, and removed parts fade away. So:

- When the user asks for more, add to the same file instead of starting over: a new note, an arrow, a box that moves into a group.
- Give every element that may change or move an `id`, and keep that id from one redraw to the next. The id is how the canvas knows it is the same thing.
- Before you change a drawing, run `read`, open the file it names, change it, and `draw` the whole file again.

## The kit

Every drawing comes with the kit: ready-made pieces in the user's light or dark colors. Use it instead of styling everything yourself.

- `<body class="hb-board">`: whiteboard paper.
- `<div class="hb-note" data-color="yellow">`: a sticky note. The colors are yellow, green, blue, pink, purple and gray.
- `<div class="hb-box">`: a box with a hand-drawn edge. `data-color` tints it.
- `<span class="hb-pill">`: a small label.
- `<section class="hb-frame" data-title="Backend">`: a titled group.
- `.hb-row`, `.hb-col` and `.hb-grid` (set `--cols`): lay things out with flex and grid, never with coordinates.
- `.hb-hand`: handwritten text.
- `.hb-sketch`: a hand-drawn wobble on an SVG or an element.
- `<hb-arrow from="api" to="db" label="reads"></hb-arrow>`: an arrow from one element to another by their ids. It follows them when they move. Add `data-style="dashed"` for a weaker link and `curve="0.3"` to bend it more. Always write the closing tag.
- Colors as CSS variables: `--hb-ink`, `--hb-muted`, `--hb-line`, `--hb-accent`, `--hb-paper`, and `--hb-yellow` and the other note colors. They follow the user's theme, so the drawing reads in light and dark.

For anything the kit doesn't have, draw with inline SVG. A new shape or path traces itself in.

A small board:

```html
<!doctype html>
<html>
<body class="hb-board">
  <div class="hb-row">
    <div class="hb-box" id="app">App</div>
    <div class="hb-box" id="api">API</div>
    <div class="hb-box" id="db">Postgres</div>
  </div>
  <div class="hb-note" id="cache" data-color="yellow">Cache the feed?</div>
  <hb-arrow from="app" to="api" label="calls"></hb-arrow>
  <hb-arrow from="api" to="db" label="reads"></hb-arrow>
</body>
</html>
```

## Rules

- Write one whole HTML document that stands by itself, with its styles inline.
- Use a script only when the drawing needs one, such as Mermaid or a chart library from a CDN. A drawing with a script of its own loads fresh on each redraw instead of changing in place.
- Keep secrets and private data out of a drawing. It can load from the network, so anything in it can reach the network.
- It can be at most 2 MiB and must be plain text.
- Give it a short `--title` so the user knows what it is.
- When the user wants the file, run `save`. When the canvas is no longer useful, close it.

## A picture or a page in a durable hobkin's message

A durable hobkin's message can also show a file from this Mac, without the canvas. Write it as a Markdown picture with the file's full path, or one from `~/`: `![The navigator, open](/full/path/navigator.png)`. An image file (PNG, JPEG, GIF, WebP or SVG) draws as the picture. An `.html` file draws as the page it makes, as a still: no script runs in it and it loads nothing, so keep its styles and images inside the file. An address on the network shows as a link only, unless it has a card.

Show one when seeing it answers better than words would: a screenshot of what you built or of what is broken, a chart of what you measured, a mockup when the question is how something should look. Most answers need none. Your words still say what it shows.

When you show the user web pages to look at or choose from, such as products, places or articles, show each as a card. Run `hobkin link <address>` for each one, with `--title`, `--price` and `--note` for what you know, and put the line it prints in your message, on a line of its own. The window draws the card with the page's picture, title and price, and cards on lines next to each other as a row. The card opens the page. When a page turns readers away, pass `--image` with the address of its photo so the card still has a picture.
