---
{
  "id": "089-link-cards",
  "title": "A web page an agent shows draws as a card",
  "kind": "work",
  "status": "doing",
  "depends": ["027-links-and-files", "003-chat", "034-durable-hobkins"],
  "updated": "2026-12-04"
}
---
# A web page an agent shows draws as a card

## Outcome

When an agent shows the user web pages to look at or choose from, such as products, places or articles, each draws in the message as a card: the page's picture, its site, its title, its price and a line about it, and a click opens the page. Cards on lines next to each other draw as a row (the user, 2026-12-04, of gift picks sent as a list of long links: "it could have built a better preview of them, with blocks, titles, price, etc, not just this", then "not gift preview, link preview, generally", "if the agent knows its showing me something"). A link the agent did not show this way stays a link.

## Decisions

- The agent shows a page on purpose: it runs `hobkin link <address>` in its turn, then writes the line the command prints, `![title](address)`, on a line of its own. The command reads the page then and keeps its card in hobkin's home, `links/<name>.json` with its picture beside it as `links/<name>.<type>`. The name is the SHA-256 of the address as `linkAddress` writes it (`packages/hobkin/src/cli/link-key.mjs`), http or https only, with no `#` part and its escapes written one way, so the window finds the card from the message's own address.
- The window never reads the page (027 A17 holds): it reads only the kept card, through the host's `file.read`, once the picture comes near the view, and keeps what it read for a minute, or ten seconds when there is no card yet (`ui/src/features/viewer/link-card.ts`). With no card it draws the picture's words, linked, as before. No host change: the window knows hobkin's home from the host's hello.
- What the agent says wins over the page: `--title`, `--price`, `--note`, and `--image` with a photo's address or a picture file on this Mac. Shops often turn automatic readers away (Mercado Livre answers with a captcha page, Pet Valu with 403), so the agent passes what it learned with its own tools, and the command still keeps a card of the agent's words when the page cannot be read, saying why in `problems`.
- From the page, the command takes its Open Graph tags first, then the first `Product` in its JSON-LD (its first offer's price), then its `<title>` and description. A price is written as the page's own language writes it; a bare `$` keeps its currency's code (`$19.99 CAD`).
- The page, every redirect and the picture are checked before they are read: an address on this Mac or its network (loopback, private, link-local, carrier and unique-local ranges, IPv4 inside IPv6 too) is never asked, because a page could name one to reach what only this Mac can. A page is read up to 1.5 MB, a picture up to 5 MB, each within 8 seconds and 4 hops. A picture is kept only when its first bytes are PNG, JPEG, GIF, WebP or AVIF, whatever it is called. The page sees a plain Safari agent, with nothing about the user in it. The check resolves a name before each read and the read resolves it again, so a name that answers differently a moment later is not caught. The agent can already read any address itself, so the check narrows what a page, not the agent, can make the command read.
- A card file is read as data: the site is required, words are cut to their limits, and the picture's name must be `<64 hex>.<type>` in the same folder, so a card cannot point the window at another file. The picture draws through an `<img>` from the `data:` address `file.read` made of its bytes.
- The card is a link that opens the page outside the app, like any link in a message, through the app's link catcher. Shop photos sit on white, as shops draw them, in light and dark.
- The chat's Markdown and the report reader both draw cards (`markdown.ts`, `ReportMarkdown.tsx`). A paragraph holding only pictures of web pages becomes a row that wraps; a picture among other words stays in its sentence.
- The main chat (`v2-runtime.md`), durable hobkins (`durable.md`, `canvas-guide.md`) and session jobs (`session-job.md`) are told when and how to show a card.

## Out of scope

- Reading a page because a message named it, for any link the agent did not show with `hobkin link`.
- Refreshing a kept card's price later, or saying how old it is on the card.
- Cards in agent activity, the prompt editor's preview or the canvas.

## Acceptance

- A1. `linkAddress` keeps only http and https addresses with no name or password, drops the `#` part and writes escapes one way; the window's card name equals the SHA-256 `hobkin link` keeps under.
- A2. `readPage` takes title, site, note, price and picture from Open Graph tags, or from the first JSON-LD `Product` and its first offer, with the price written in the page's language and a bare `$` keeping its code.
- A3. `hobkin link` keeps the card and its picture in `links/`, the agent's words winning, and prints the Markdown line that shows it, its words escaped.
- A4. A page that cannot be read still gives a card of the agent's words, and says why and how to add a picture.
- A5. No address on this Mac or its network is asked, for the page, a redirect or the picture.
- A6. A picture is kept only when its bytes are a picture of 5 MB or less; a picture file on this Mac can be given.
- A7. The command takes one web address and its own words, and refuses anything else, keeping nothing.
- A8. In a message, a picture of a web page with a kept card draws the card, linked to the page; only the card's files are read.
- A9. With no card, the picture is its words, linked, and the card is not looked for again at once.
- A10. A card file that is not a card shows the words, and a picture name outside the card's own files is never read.
- A11. Pictures of web pages on lines of their own draw as a row; among other words, or of a local file, they keep their paragraph.

## Proof

- A1. `packages/hobkin/test/cli-link.test.mjs` › "an address is kept one way, and only a web address is kept" and `ui/test/link-card.test.ts` › "the window finds a card under the very name hobkin link keeps it under: the SHA-256 of its address"
- A2. `packages/hobkin/test/cli-link.test.mjs` › "a page gives its card from its tags, or from the product it describes"
- A3. `packages/hobkin/test/cli-link.test.mjs` › "a card is kept with its picture, and what the agent says wins over the page". Live, 2026-12-04: `hobkin link` kept cards for two Mercado Livre listings (captcha page, so the agent's words and photo addresses) and a PetSmart page (price and photo from its JSON-LD); the three pictures are the right products.
- A4. `packages/hobkin/test/cli-link.test.mjs` › "a page that turns the reader away still gives a card of the agent's own words"
- A5. `packages/hobkin/test/cli-link.test.mjs` › "nothing on this Mac or its network is read, however the page points at it"
- A6. `packages/hobkin/test/cli-link.test.mjs` › "a picture is kept only when its bytes are a picture, within its size"
- A7. `packages/hobkin/test/cli-link.test.mjs` › "the command takes one web address and its own words"
- A8. `ui/test/link-card.test.ts` › "a picture of a web page with a kept card draws the card: picture, site, title, price and note, linked to the page"
- A9. `ui/test/link-card.test.ts` › "a picture of a web page with no card is its words, linked, and only its card file was looked for", and 027 A17's tests still pass.
- A10. `ui/test/link-card.test.ts` › "a card file that is not a card shows the words, and a bad picture name is never read"
- A11. `ui/test/link-card.test.ts` › "pictures of web pages on lines of their own draw side by side; among other words they stay where they are"

## Steps

- [x] S1 (A1, A2, A3, A4, A5, A6, A7). `hobkin link`: the address, the page, the picture, the card.
- [x] S2 (A8, A9, A10, A11). The card in the chat and the report reader.
- [x] S3 (A3, A8, A11). The agents are told: main, durable, session jobs and the canvas guide.
- [ ] S4 (A8, A9, A11). The user sees the cards in the window and approves how they look. The running dev server compiled the card modules on 2026-12-04, but visual approval remains pending.
