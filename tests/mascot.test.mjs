// Checks for Atelier's mascot: the SVG assets, the <Mascot> component, its CSS
// and the app icon.   npm run test:mascot
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p), 'utf8');
const STATES = ['default', 'happy', 'thinking', 'working', 'waiting', 'sleeping', 'error', 'celebrating', 'curious'];
const svgs = Object.fromEntries(STATES.map((s) => [s, read(`src/renderer/assets/mascot/mascot-${s}.svg`)]));
const css = read('src/renderer/components/mascot/mascot.css');
const COLOR = read('scripts/mascot/build-mascot.mjs').match(/MASCOT_COLOR = '(#[0-9A-Fa-f]{6})'/)[1];

/** Minimal well-formedness check: every tag closes, in order. */
function balanced(xml) {
  const stack = [];
  for (const m of xml.matchAll(/<(\/?)([a-zA-Z][\w:-]*)[^>]*?(\/?)>/g)) {
    const [, close, name, self] = m;
    if (self) continue;
    if (close) {
      if (stack.pop() !== name) return false;
    } else stack.push(name);
  }
  return stack.length === 0;
}
const attrsOf = (xml, cls) => [...xml.matchAll(new RegExp(`<[a-z]+ class="${cls}"[^>]*>`, 'g'))].map((m) => m[0]);

describe('mascot SVG assets', () => {
  for (const s of STATES) {
    test(`${s}: clean, single-colour vector`, () => {
      const x = svgs[s];
      assert.ok(balanced(x), 'tags balance');
      assert.match(x, /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" viewBox="0 0 64 64"/);
      assert.ok(x.includes(`color="${COLOR}"`), 'root carries the mascot colour');
      assert.doesNotMatch(x, /<(filter|image|linearGradient|radialGradient|pattern|text|script|style|foreignObject)\b/i, 'no filters, gradients, raster, text or script');
      // the only non-currentColor paint is the black/white of the face mask
      const outsideMask = x.replace(/<mask[\s\S]*?<\/mask>/, '');
      for (const [, v] of outsideMask.matchAll(/\b(?:fill|stroke)="([^"]+)"/g)) assert.ok(['currentColor', 'none'].includes(v), `paint ${v} must be currentColor`);
      for (const [, v] of x.match(/<mask[\s\S]*?<\/mask>/)[0].matchAll(/\bfill="([^"]+)"/g)) assert.ok(['#fff', '#000'].includes(v), `mask paint ${v}`);
      assert.doesNotMatch(x, /\b(opacity|style)=/, 'no per-part opacity or inline styles');
      assert.match(x, /<mask id="m-face"[^>]*>/, 'face is cut out with one mask');
      assert.match(x, /class="m-body" d="[^"]+" mask="url\(#m-face\)"/, 'body uses the face mask');
      assert.equal((x.match(/<mask /g) ?? []).length, 1);
      for (const cls of ['m-anim', 'm-fig', 'm-legs', 'm-step-l', 'm-step-r', 'm-leg-l', 'm-leg-r', 'm-top', 'm-sway', 'm-hat', 'm-beret', 'm-body', 'm-eyes']) assert.ok(x.includes(`class="${cls}"`), `hook ${cls}`);
      // the parts CSS moves must not carry a transform attribute (CSS would fight it)
      for (const cls of ['m-anim', 'm-sway', 'm-hat', 'm-eyes', 'm-step-l', 'm-step-r', 'm-fx-\\d']) for (const tag of attrsOf(x, cls)) assert.doesNotMatch(tag, /transform=/, tag);
      assert.ok(x.length < 6000, 'small file');
    });
  }

  test('all states are the same figure', () => {
    const bodyOutline = (x) => x.match(/class="m-body" d="([^"]+)"/)[1];
    const ref = bodyOutline(svgs.default);
    const same = STATES.filter((s) => bodyOutline(svgs[s]) === ref);
    // only sleeping squashes the body a little
    assert.deepEqual(STATES.filter((s) => !same.includes(s)), ['sleeping']);
    const beretShape = (x) => x.match(/class="m-beret" d="([^"]+)"/)[1];
    const berets = new Set(STATES.map((s) => beretShape(svgs[s]).replace(/[\d.]+/g, '#')));
    assert.equal(berets.size, 1, 'the beret has the same construction everywhere');
  });

  test('generator output is committed and deterministic', () => {
    execFileSync(process.execPath, [join(root, 'scripts/mascot/build-mascot.mjs')]);
    for (const s of STATES) assert.equal(read(`src/renderer/assets/mascot/mascot-${s}.svg`), svgs[s], `${s} matches the generator`);
  });
});

describe('<Mascot> component', () => {
  let dir;
  let mod;
  let React;
  let renderToStaticMarkup;
  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'mascot-test-'));
    const out = join(dir, 'mascot.mjs');
    await build({
      entryPoints: [join(root, 'src/renderer/components/mascot/Mascot.tsx')],
      outfile: out,
      bundle: true,
      format: 'esm',
      platform: 'node',
      jsx: 'automatic',
      external: ['react', 'react/jsx-runtime'],
      logLevel: 'silent',
      plugins: [
        {
          name: 'vite-like',
          setup(b) {
            b.onResolve({ filter: /\?raw$/ }, (a) => ({ path: join(a.resolveDir, a.path.replace(/\?raw$/, '')), namespace: 'raw' }));
            b.onLoad({ filter: /.*/, namespace: 'raw' }, (a) => ({ contents: readFileSync(a.path, 'utf8'), loader: 'text' }));
            b.onLoad({ filter: /\.css$/ }, () => ({ contents: '', loader: 'js' }));
          },
        },
      ],
      nodePaths: [join(root, 'node_modules')],
    });
    // the bundle imports react from the repo's node_modules
    const { createRequire } = await import('node:module');
    const req = createRequire(join(root, 'package.json'));
    React = req('react');
    ({ renderToStaticMarkup } = req('react-dom/server'));
    const src = readFileSync(out, 'utf8')
      .replaceAll('from "react/jsx-runtime"', `from ${JSON.stringify(pathToFileURL(req.resolve('react/jsx-runtime')).href)}`)
      .replaceAll('from "react"', `from ${JSON.stringify(pathToFileURL(req.resolve('react')).href)}`);
    const patched = join(dir, 'mascot.patched.mjs');
    (await import('node:fs')).writeFileSync(patched, src);
    mod = await import(pathToFileURL(patched).href);
  });
  after(() => dir && rmSync(dir, { recursive: true, force: true }));

  const html = (props) => renderToStaticMarkup(React.createElement(mod.Mascot, props));

  test('knows exactly the nine states', () => {
    assert.deepEqual([...mod.MASCOT_STATES], STATES);
    for (const s of STATES) assert.ok(mod.MASCOT_STATE_LABEL[s]);
  });

  test('renders every state with its artwork', () => {
    for (const s of STATES) {
      const h = html({ state: s, size: 32 });
      assert.match(h, new RegExp(`class="mascot" data-state="${s}"`));
      assert.match(h, new RegExp(`data-state="${s}">\\s*<g class="m-anim">`), 'svg inlined');
      assert.doesNotMatch(h, /id="m-face"/, 'mask id made unique per instance');
      assert.match(h, /<mask id="m-face-[\w-]+"/);
      assert.doesNotMatch(h, /<title>/, 'svg title stripped; the wrapper carries the name');
    }
  });

  test('scales via size', () => {
    assert.match(html({ size: 16 }), /style="width:16px;height:16px"/);
    assert.match(html({ size: 16 }), /data-size="small"/);
    assert.match(html({ size: 64 }), /data-size="large"/);
    assert.doesNotMatch(html({ size: 32 }), /data-size=/);
  });

  test('decorative by default, labelled when asked', () => {
    const plain = html({});
    assert.match(plain, /aria-hidden="true"/);
    assert.doesNotMatch(plain, /role=/);
    const named = html({ label: 'Claude is thinking', state: 'thinking' });
    assert.match(named, /role="img"/);
    assert.match(named, /aria-label="Claude is thinking"/);
    assert.doesNotMatch(named, /aria-hidden/);
  });

  test('animation, idle life, hover and activity are opt-in', () => {
    assert.doesNotMatch(html({}), /data-animated|data-interactive|data-idle|data-activity/);
    assert.match(html({ animated: true, interactive: true }), /data-animated="true"/);
    assert.match(html({ animated: true, interactive: true }), /data-interactive="true"/);
    assert.match(html({ idle: true }), /data-idle="true"/);
    assert.doesNotMatch(html({ idle: true, animated: true }), /data-idle/, 'a state animation replaces the idle cycle');
    assert.match(html({ activity: 'typing' }), /data-activity="typing"/);
  });

  test('two mascots on one page get different face masks', () => {
    const page = renderToStaticMarkup(React.createElement('div', null, React.createElement(mod.Mascot, { state: 'default' }), React.createElement(mod.Mascot, { state: 'default' })));
    const ids = [...page.matchAll(/<mask id="([^"]+)"/g)].map((m) => m[1]);
    assert.equal(ids.length, 2);
    assert.notEqual(ids[0], ids[1]);
    for (const id of ids) assert.ok(page.includes(`url(#${id})`));
  });

  test('motion setting sets the root attribute', () => {
    const attrs = {};
    globalThis.document = { documentElement: { setAttribute: (k, v) => (attrs[k] = v) } };
    try {
      mod.applyMascotMotion('off');
      assert.equal(attrs['data-mascot-motion'], 'off');
      mod.applyMascotMotion(undefined);
      assert.equal(attrs['data-mascot-motion'], 'system');
    } finally {
      delete globalThis.document;
    }
  });

  test('unknown state falls back to default', () => {
    assert.match(html({ state: 'dancing' }), /data-state="default"/);
    assert.equal(mod.isMascotState('thinking'), true);
    assert.equal(mod.isMascotState('nope'), false);
  });

  test('is memoised', () => {
    assert.equal(mod.Mascot.$$typeof, Symbol.for('react.memo'));
  });

  test('extra class names are kept', () => {
    assert.match(html({ className: 'no-drag' }), /class="mascot no-drag"/);
  });
});

describe('mascot CSS', () => {
  test('colour is defined once and matches the artwork', () => {
    const defs = [...css.matchAll(/--mascot:\s*([^;]+);/g)].map((m) => m[1].trim().toLowerCase());
    assert.deepEqual(defs, [COLOR.toLowerCase()]);
    assert.doesNotMatch(read('src/renderer/styles.css'), /--mascot/, 'not redefined by the theme');
  });

  test('loops only run on animated mascots', () => {
    for (const m of css.matchAll(/([^{}]+)\{[^{}]*infinite[^{}]*\}/g)) {
      const sel = m[1].trim();
      // split the selector list on top-level commas only (not inside :is(...))
      const parts = [];
      let depth = 0;
      let cur = '';
      for (const ch of sel) {
        if (ch === '(') depth++;
        if (ch === ')') depth--;
        if (ch === ',' && depth === 0) (parts.push(cur), (cur = ''));
        else cur += ch;
      }
      parts.push(cur);
      for (const part of parts) assert.match(part, /\[data-(animated|idle)\]/, `looping rule without opt-in: ${part.trim()}`);
    }
  });

  test('posed parts keep their pose (CSS never re-originates an element with a transform attribute)', () => {
    // these carry transform attributes in some states; CSS only moves their wrappers
    for (const cls of ['m-top', 'm-beret', 'm-leg-l', 'm-leg-r']) assert.doesNotMatch(css, new RegExp(`\\.${cls}\\b[^{]*\\{[^}]*(transform-origin|translate|rotate|scale)`), cls);
  });

  test('reduced motion turns everything off, hidden windows pause', () => {
    const rm = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'));
    assert.match(rm, /:root:not\(\[data-mascot-motion='full'\]\) \.mascot \*/);
    assert.match(rm, /animation: none !important/);
    assert.match(css, /:root\[data-mascot-motion='off'\] \.mascot \*[^{]*\{\s*animation: none !important/, 'the off setting stops everything');
    assert.match(css, /:root\[data-app-hidden\] \.mascot \*[^{]*\{\s*animation-play-state: paused !important/);
  });

  test('contrast of at least 3:1 on every Atelier surface, light and dark', () => {
    const lum = (hex) => {
      const c = hex.match(/\w\w/g).map((h) => parseInt(h, 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    };
    const ratio = (a, b) => {
      const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
      return (x + 0.05) / (y + 0.05);
    };
    const styles = read('src/renderer/styles.css');
    const surfaces = [...styles.matchAll(/--(chrome|bg|panel|raised|overlay):\s*(#[0-9a-fA-F]{6});/g)].map((m) => m[2]);
    assert.ok(surfaces.length >= 8, 'found light and dark surfaces');
    for (const s of surfaces) assert.ok(ratio(COLOR, s) >= 3, `${COLOR} on ${s}: ${ratio(COLOR, s).toFixed(2)}`);
  });
});

describe('app icon', () => {
  test('ICO carries 16 to 256 px, PNG is 1024 px', () => {
    const ico = readFileSync(join(root, 'build/icon.ico'));
    assert.equal(ico.readUInt16LE(2), 1);
    const n = ico.readUInt16LE(4);
    const sizes = [];
    for (let i = 0; i < n; i++) {
      const e = 6 + 16 * i;
      sizes.push(ico[e] || 256);
      const off = ico.readUInt32LE(e + 12);
      assert.equal(ico.subarray(off, off + 4).toString('hex'), '89504e47', 'PNG entry');
    }
    for (const s of [16, 24, 32, 48, 256]) assert.ok(sizes.includes(s), `has ${s}px`);
    const png = readFileSync(join(root, 'build/icon.png'));
    assert.equal(png.readUInt32BE(16), 1024);
    assert.equal(png.readUInt32BE(20), 1024);
  });

  test('icon sources are the mascot, with no text', () => {
    for (const f of ['build/icon.svg', 'build/icon-small.svg']) {
      const x = read(f);
      assert.ok(balanced(x));
      assert.doesNotMatch(x, /<(text|image|filter|linearGradient)\b/);
      assert.ok(x.includes(`color="${COLOR}"`));
    }
  });
});
