import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { linkKeyOf, readPage, runLinkCommand } from '../src/cli/link.mjs';
import { linkAddress } from '../src/cli/link-key.mjs';

const temp = () => mkdtempSync(join(tmpdir(), 'hobkin-link-'));
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
const PUBLIC = async () => [{ address: '93.184.216.34', family: 4 }];

/** A web that answers from a table, and remembers what was asked of it. */
function web(pages) {
  const asked = [];
  const fetch = async (address, init) => {
    asked.push({ address, init });
    const page = pages[address];
    if (!page) return new Response('gone', { status: 404 });
    if (page.to) return new Response(null, { status: 302, headers: { location: page.to } });
    return new Response(page.body, { status: page.status ?? 200, headers: { 'content-type': page.type ?? 'text/html; charset=utf-8' } });
  };
  return { fetch, asked };
}

const SHOP = `<!doctype html><html lang="pt-BR"><head>
<title>Fallback title</title>
<meta property="og:title" content="LEGO Classic Caixa M&eacute;dia &amp; Pe&#231;as 10696">
<meta property="og:site_name" content="Mercado Livre">
<meta name="description" content="484 pe&ccedil;as, 35 cores">
<meta property="og:image" content="/fotos/lego.png">
<meta property="product:price:amount" content="242.9">
<meta property="product:price:currency" content="BRL">
</head><body>…</body></html>`;

const STORE = `<!doctype html><html lang="en-CA"><head><title>KONG Classic Stuffable Treat-Dispensing Dog Toy</title>
<meta name="description" content="Buy KONG Classic at PetSmart"/></head><body>
<script type="application/ld+json">{"@type":"BreadcrumbList","itemListElement":[]}</script>
<script type="application/ld+json">[{"@type":"Product","name":"KONG Classic","image":"https://images.store.example/kong","offers":{"@type":"Offer","priceCurrency":"CAD","price":"19.99"}},{"@type":"Product","name":"KONG Classic XL","offers":{"price":"36.99","priceCurrency":"CAD"}}]</script>
</body></html>`;

test('an address is kept one way, and only a web address is kept', () => {
  assert.equal(linkAddress('https://Shop.example/a|b#reviews'), linkAddress('https://shop.example/a%7Cb'));
  assert.equal(linkAddress('https://shop.example/caf%C3%A9'), linkAddress('https://shop.example/café'));
  for (const address of ['file:///etc/passwd', 'javascript:alert(1)', 'https://user:pw@shop.example/', '/Users/x/a.png', '~/a.png', 'nonsense', '', `https://shop.example/${'a'.repeat(5000)}`]) {
    assert.equal(linkAddress(address), null, address);
  }
  assert.match(linkKeyOf(linkAddress('https://shop.example/p/1')), /^[0-9a-f]{64}$/);
});

test("a page gives its card from its tags, or from the product it describes", () => {
  assert.deepEqual(readPage(SHOP, new URL('https://www.mercadolivre.com.br/p/MLB1')), {
    title: 'LEGO Classic Caixa Média & Peças 10696',
    site: 'Mercado Livre',
    note: '484 peças, 35 cores',
    price: 'R$ 242,90',
    picture: 'https://www.mercadolivre.com.br/fotos/lego.png',
  });

  // The first product on the page, its first offer. A bare dollar sign keeps its currency's code.
  assert.deepEqual(readPage(STORE, new URL('https://www.petsmart.ca/kong.html')), {
    title: 'KONG Classic',
    site: null,
    note: 'Buy KONG Classic at PetSmart',
    price: '$19.99 CAD',
    picture: 'https://images.store.example/kong',
  });

  assert.deepEqual(readPage('<p>nothing here</p>', new URL('https://shop.example/')), { title: null, site: null, note: null, price: null, picture: null });
});

test('a card is kept with its picture, and what the agent says wins over the page', async () => {
  const root = temp();
  const { fetch, asked } = web({
    'https://www.mercadolivre.com.br/p/MLB1': { body: SHOP },
    'https://www.mercadolivre.com.br/fotos/lego.png': { body: PNG, type: 'image/png' },
  });

  const result = await runLinkCommand(root, ['https://www.mercadolivre.com.br/p/MLB1', '--title', 'LEGO Classic 10696 [484 pieces]', '--note', 'For Theo · ages 4+'], { fetch, resolve: PUBLIC, now: Date.UTC(2026, 11, 4) });

  assert.equal(result.markdown, '![LEGO Classic 10696 \\[484 pieces\\]](https://www.mercadolivre.com.br/p/MLB1)');
  assert.deepEqual(result.card, { title: 'LEGO Classic 10696 [484 pieces]', site: 'Mercado Livre', price: 'R$ 242,90', note: 'For Theo · ages 4+', picture: true });
  assert.deepEqual(result.problems, []);
  assert.equal(asked[0].init.redirect, 'manual', 'every hop is checked before it is followed');

  const name = linkKeyOf(linkAddress('https://www.mercadolivre.com.br/p/MLB1'));
  const kept = JSON.parse(readFileSync(join(root, 'links', `${name}.json`), 'utf8'));
  assert.deepEqual(kept, {
    version: 1,
    url: 'https://www.mercadolivre.com.br/p/MLB1',
    site: 'Mercado Livre',
    title: 'LEGO Classic 10696 [484 pieces]',
    price: 'R$ 242,90',
    note: 'For Theo · ages 4+',
    picture: `${name}.png`,
    savedAt: '2026-12-04T00:00:00.000Z',
  });
  assert.deepEqual([...readFileSync(join(root, 'links', `${name}.png`))], [...PNG]);
  assert.deepEqual(readdirSync(join(root, 'links')).filter(file => file.endsWith('.tmp')), []);
});

test("a page that turns the reader away still gives a card of the agent's own words", async () => {
  const root = temp();
  const { fetch } = web({ 'https://www.petvalu.ca/product/jump': { body: 'no', status: 403 } });

  const result = await runLinkCommand(root, ['https://www.petvalu.ca/product/jump', '--title', 'JUMP! Turn Around', '--price', '$19.49 CAD'], { fetch, resolve: PUBLIC });

  assert.deepEqual(result.card, { title: 'JUMP! Turn Around', site: 'petvalu.ca', price: '$19.49 CAD', note: null, picture: false });
  assert.match(result.problems.join(' '), /403/);
  assert.match(result.problems.join(' '), /--image/, 'it says how to give the card a picture');
});

test('nothing on this Mac or its network is read, however the page points at it', async () => {
  for (const address of ['127.0.0.1', '10.0.0.5', '172.20.1.1', '192.168.1.2', '169.254.169.254', '100.100.1.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:7f00:1']) {
    const root = temp();
    const { fetch, asked } = web({ 'https://router.example/': { body: SHOP } });
    const result = await runLinkCommand(root, ['https://router.example/', '--title', 'Router'], { fetch, resolve: async () => [{ address, family: address.includes(':') ? 6 : 4 }] });
    assert.equal(asked.length, 0, address);
    assert.match(result.problems.join(' '), /this Mac or its network/, address);
    assert.equal(result.card.title, 'Router');
  }

  // A public page whose picture, or whose next hop, is on the local network.
  const root = temp();
  const { fetch, asked } = web({
    'https://shop.example/a': { body: '<meta property="og:image" content="http://192.168.1.1/reboot">' },
    'https://shop.example/b': { to: 'http://10.0.0.1/admin' },
  });
  const resolve = async host => [{ address: /^\d/.test(host) ? host : '93.184.216.34', family: 4 }];
  const picture = await runLinkCommand(root, ['https://shop.example/a'], { fetch, resolve });
  assert.equal(picture.card.picture, false);
  const hop = await runLinkCommand(root, ['https://shop.example/b'], { fetch, resolve });
  assert.match(hop.problems.join(' '), /this Mac or its network/);
  assert.deepEqual(asked.map(({ address }) => address), ['https://shop.example/a', 'https://shop.example/b']);
});

test('a picture is kept only when its bytes are a picture, within its size', async () => {
  const root = temp();
  const big = new Uint8Array(5 * 1024 * 1024 + 10);
  big.set(PNG);
  const { fetch } = web({
    'https://shop.example/fake': { body: '<meta property="og:image" content="/fake.png">' },
    'https://shop.example/fake.png': { body: '<html>not a picture</html>', type: 'image/png' },
    'https://shop.example/huge': { body: '<meta property="og:image" content="/huge.png">' },
    'https://shop.example/huge.png': { body: big, type: 'image/png' },
  });
  for (const page of ['fake', 'huge']) {
    const result = await runLinkCommand(root, [`https://shop.example/${page}`], { fetch, resolve: PUBLIC });
    assert.equal(result.card.picture, false, page);
    assert.equal(readdirSync(join(root, 'links')).some(file => !file.endsWith('.json')), false, page);
  }

  // A picture on this Mac, such as a screenshot, is copied in.
  const file = join(root, 'shot.png');
  writeFileSync(file, PNG);
  const local = await runLinkCommand(root, ['https://shop.example/huge', '--image', file], { fetch, resolve: PUBLIC });
  assert.equal(local.card.picture, true);
});

test('the command takes one web address and its own words', async () => {
  const root = temp();
  const quiet = { fetch: async () => new Response('', { status: 404 }), resolve: PUBLIC };
  await assert.rejects(runLinkCommand(root, [], quiet), /Usage: hobkin link/);
  await assert.rejects(runLinkCommand(root, ['https://a.example/', 'https://b.example/'], quiet), /one address/);
  await assert.rejects(runLinkCommand(root, ['https://a.example/', '--colour', 'red'], quiet), /--colour/);
  await assert.rejects(runLinkCommand(root, ['https://a.example/', '--title'], quiet), /--title/);
  await assert.rejects(runLinkCommand(root, ['file:///etc/passwd'], quiet), /http or https/);
  assert.equal(existsSync(join(root, 'links')), false, 'a refused command keeps nothing');
});
