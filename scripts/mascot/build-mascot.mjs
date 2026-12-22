// Generates Atelier's mascot ("Klötzli") as plain SVG files.
//
//   node scripts/mascot/build-mascot.mjs
//
// One figure, nine states. Every state is built from the same parts below, so
// the states can't drift apart: only posture, eyes and a few small marks change.
// Output (committed, loaded by the renderer and the icon script):
//   src/renderer/assets/mascot/mascot-<state>.svg
//   build/icon.svg        app icon source (large sizes)
//   build/icon-small.svg  app icon source tuned for 16-24 px
//
// Rules the files follow (checked by tests/mascot.test.mjs):
//   - one colour only: everything is currentColor; the root sets color to the
//     mascot ochre so the files also look right when opened on their own
//   - the face is cut out of the body, never painted on: with a mask in the
//     animated assets (so the eyes can look around and blink), with an
//     even-odd cut-out in the icons
//   - no gradients, filters, images, text or scripts
//   - class hooks for the CSS animations in mascot.css: m-anim (whole figure),
//     m-sway (body + hat), m-hat, m-eyes, m-step-l / m-step-r (legs), m-fx
//     (marks). None of these carries a transform attribute, so CSS can move
//     them with translate/rotate/scale without disturbing the pose.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const MASCOT_COLOR = '#B8752A'; // "Atelier-Ocker"
export const STATES = ['default', 'happy', 'thinking', 'working', 'waiting', 'sleeping', 'error', 'celebrating', 'curious'];

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const n = (v) => +v.toFixed(2);

// ------------------------------------------------------------------ shapes
/** Rounded rectangle with a separate radius per corner (tl, tr, br, bl). */
function rrect(x, y, w, h, [tl, tr, br, bl]) {
  // straight edges of zero length are left out, so pills don't carry dead segments
  const seg = (cmd, v, len) => (len > 0.001 ? `${cmd}${n(v)}` : '');
  return [
    `M${n(x + tl)} ${n(y)}`,
    seg('H', x + w - tr, w - tl - tr),
    `A${tr} ${tr} 0 0 1 ${n(x + w)} ${n(y + tr)}`,
    seg('V', y + h - br, h - tr - br),
    `A${br} ${br} 0 0 1 ${n(x + w - br)} ${n(y + h)}`,
    seg('H', x + bl, w - br - bl),
    `A${bl} ${bl} 0 0 1 ${n(x)} ${n(y + h - bl)}`,
    seg('V', y + tl, h - bl - tl),
    `A${tl} ${tl} 0 0 1 ${n(x + tl)} ${n(y)}`,
    'Z',
  ].join('');
}
/** Pill centred on (cx, cy). */
const pill = (cx, cy, w, h) => {
  const r = Math.min(w, h) / 2;
  return rrect(cx - w / 2, cy - h / 2, w, h, [r, r, r, r]);
};
const circle = (cx, cy, r) => `M${n(cx - r)} ${n(cy)}A${r} ${r} 0 1 0 ${n(cx + r)} ${n(cy)}A${r} ${r} 0 1 0 ${n(cx - r)} ${n(cy)}Z`;
/** A thick arc with round ends, as a closed shape (so it can be a cut-out). */
function arcBand(cx, cy, r, t, a0, a1) {
  const rad = (a) => (a * Math.PI) / 180;
  const p = (rr, a) => [n(cx + rr * Math.cos(rad(a))), n(cy + rr * Math.sin(rad(a)))];
  const ro = r + t / 2;
  const ri = r - t / 2;
  const large = Math.abs(a1 - a0) > 180 ? 1 : 0;
  const [x0, y0] = p(ro, a0);
  const [x1, y1] = p(ro, a1);
  const [x2, y2] = p(ri, a1);
  const [x3, y3] = p(ri, a0);
  const c = t / 2;
  return `M${x0} ${y0}A${ro} ${ro} 0 ${large} 1 ${x1} ${y1}A${c} ${c} 0 0 1 ${x2} ${y2}A${ri} ${ri} 0 ${large} 0 ${x3} ${y3}A${c} ${c} 0 0 1 ${x0} ${y0}Z`;
}
/** Capsule between two points, thickness t. */
function capsule(x1, y1, x2, y2, t) {
  const a = Math.atan2(y2 - y1, x2 - x1);
  const ox = (Math.sin(a) * t) / 2;
  const oy = (-Math.cos(a) * t) / 2;
  const r = t / 2;
  return `M${n(x1 + ox)} ${n(y1 + oy)}L${n(x2 + ox)} ${n(y2 + oy)}A${r} ${r} 0 0 1 ${n(x2 - ox)} ${n(y2 - oy)}L${n(x1 - ox)} ${n(y1 - oy)}A${r} ${r} 0 0 1 ${n(x1 + ox)} ${n(y1 + oy)}Z`;
}

// ------------------------------------------------------------------ figure
// 64 x 64 artboard. The body is a compact block with uneven corners: tight
// under the beret (top left), soft on the face side (top right). The face sits
// right of centre, so Klötzli always seems to look a little past you. Stubby
// legs with feet pointing the same way. The flat, tilted beret is the
// asymmetric signature: it's the one thing a generic robot never wears.
const BODY = { x: 14, y: 21, w: 36, h: 27, r: [6, 13, 9, 9] };
const EYE = { l: [31, 33], r: [41.5, 33], w: 4.2, h: 8.4 };

function body({ squash = 0 } = {}) {
  const { x, y, w, h, r } = BODY;
  return rrect(x, y + squash, w, h - squash, r);
}
function beret({ dx = 0, dy = 0, rot = -9 } = {}) {
  // a flattened slab with a small stalk, tilted down over the left edge
  const cx = 26 + dx;
  const cy = 15.4 + dy;
  const slab = rrect(cx - 15, cy - 4, 29, 7.4, [5.5, 6.5, 2.2, 2.2]);
  const stalk = capsule(cx + 1.2, cy - 3.5, cx + 2.2, cy - 7, 2.8);
  return { d: slab + stalk, transform: `rotate(${rot} ${cx} ${cy})` };
}
function legs({ left = {}, right = {} } = {}) {
  const leg = (x, { lift = 0, rot = 0 }) => {
    const top = 44;
    const d = rrect(x, top - lift, 5.4, 13, [1.5, 1.5, 2.7, 2.7]) + pill(x + 5.4, 54.8 - lift, 10.8, 4.6);
    return { d, transform: rot ? `rotate(${rot} ${x + 2.7} ${top})` : null };
  };
  return { l: leg(22.5, left), r: leg(35.5, right) };
}

const eyesOpen = ({ dx = 0, dy = 0, lh = EYE.h, rh = EYE.h, lw = EYE.w, rw = EYE.w } = {}) => [
  pill(EYE.l[0] + dx, EYE.l[1] + dy, lw, lh),
  pill(EYE.r[0] + dx, EYE.r[1] + dy, rw, rh),
];
const eyesHappy = (dy = 0) => [arcBand(EYE.l[0], EYE.l[1] + 2 + dy, 3, 2.6, 200, 340), arcBand(EYE.r[0], EYE.r[1] + 2 + dy, 3, 2.6, 200, 340)];
const eyesClosed = (dy = 0) => [capsule(EYE.l[0] - 2.6, EYE.l[1] + 2 + dy, EYE.l[0] + 2.6, EYE.l[1] + 2 + dy, 2.4), capsule(EYE.r[0] - 2.6, EYE.r[1] + 2 + dy, EYE.r[0] + 2.6, EYE.r[1] + 2 + dy, 2.4)];

// state -> parts. `top` rotates body + beret together, `fig` moves the whole figure.
const DEFS = {
  default: () => ({ eyes: eyesOpen() }),
  happy: () => ({ eyes: eyesHappy(), fig: 'translate(0 -1)' }),
  thinking: () => ({
    eyes: eyesOpen({ dx: 1.6, dy: -2.4, rh: 7 }),
    top: 'rotate(-4 32 48)',
    beret: { rot: -14, dy: 0.4 },
    fx: [`<circle class="m-fx-1" cx="55" cy="15" r="1.7"/>`, `<circle class="m-fx-2" cx="58.6" cy="9.2" r="2.3"/>`],
  }),
  working: () => ({
    eyes: eyesOpen({ dx: 1.8, dy: 2.2, lh: 5.4, rh: 5.4 }),
    top: 'rotate(3 32 48)',
    beret: { rot: -4, dx: 1 },
    legs: { left: { rot: 8 }, right: { rot: -6 } },
    fx: [`<path class="m-fx-1" d="${capsule(54.5, 26, 58.5, 24, 2.2)}"/>`, `<path class="m-fx-2" d="${capsule(55, 32, 59.5, 32, 2.2)}"/>`],
  }),
  waiting: () => ({
    eyes: eyesOpen({ dx: -2.2 }),
    legs: { right: { lift: 2.2 } },
    fx: [1, 2, 3].map((i) => `<circle class="m-fx-${i}" cx="${n(50.8 + i * 3.6)}" cy="27" r="1.25"/>`),
  }),
  sleeping: () => ({
    eyes: eyesClosed(1.5),
    body: { squash: 2 },
    beret: { rot: -16, dy: 2.4, dx: 1 },
    fx: [
      `<path class="m-fx-1" d="M50.5 12h5l-5 5.6h5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`,
      `<path class="m-fx-2" d="M57.4 4.4h3.6l-3.6 4h3.6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>`,
    ],
  }),
  error: () => ({
    eyes: [pill(EYE.l[0] - 0.5, EYE.l[1] + 0.5, EYE.w, EYE.h), circle(EYE.r[0] + 0.5, EYE.r[1] - 1.5, 2.3)],
    mouth: [capsule(33.5, 42.2, 39.5, 40.6, 2.2)],
    top: 'rotate(5 32 48)',
    beret: { rot: 2, dy: -0.6 },
    fx: [`<path class="m-fx-1" d="M50.5 11.5c1.6-3.2 4.4-3.2 5 0s3.4 3.2 5 0" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>`],
  }),
  celebrating: () => ({
    eyes: eyesHappy(-0.5),
    mouth: [arcBand(36.25, 38.6, 3, 2.4, 25, 155)],
    fig: 'translate(0 -2.5)',
    beret: { rot: 8, dy: -3.4 },
    legs: { left: { rot: 14 }, right: { rot: -14 } },
    fx: [
      `<path class="m-fx-1" d="${capsule(8.5, 14, 5.5, 10.5, 2.2)}"/>`,
      `<path class="m-fx-2" d="${capsule(55.5, 13.5, 59, 9.5, 2.2)}"/>`,
      `<path class="m-fx-3" d="${capsule(56.5, 21, 61, 20, 2.2)}"/>`,
    ],
  }),
  curious: () => ({
    eyes: [circle(EYE.l[0] + 1, EYE.l[1] + 0.6, 2.2), pill(EYE.r[0] + 1.4, EYE.r[1] - 0.6, 5, 9.8)],
    top: 'rotate(6 32 48)',
    beret: { rot: -2, dx: 0.6 },
  }),
};

/**
 * Animated assets cut the face out with a mask, so the eyes can move (look,
 * blink) while the body stays one solid shape. Icons use a plain even-odd
 * cut-out: same look, nothing to animate. The mask id "m-face" is replaced
 * with a unique id per instance by the <Mascot> component.
 */
function svgFor(state, { viewBox = '0 0 64 64', title = true, icon = false, small = false } = {}) {
  const d = DEFS[state]();
  const b = beret(d.beret);
  const lg = legs(d.legs);
  const eyes = small ? [pill(EYE.l[0] - 0.4, EYE.l[1], 5.6, 10), pill(EYE.r[0] + 0.4, EYE.r[1], 5.6, 10)] : d.eyes;
  const mouth = small ? [] : (d.mouth ?? []);
  const t = (tr) => (tr ? ` transform="${tr}"` : '');
  const bodyPath = icon
    ? `<path class="m-body" fill-rule="evenodd" d="${body(d.body)}${[...eyes, ...mouth].join('')}"/>`
    : [
        `<mask id="m-face" maskUnits="userSpaceOnUse" x="0" y="0" width="64" height="64">`,
        `<rect width="64" height="64" fill="#fff"/>`,
        `<g class="m-eyes" fill="#000"><path d="${eyes.join('')}"/></g>`,
        mouth.length ? `<path class="m-mouth" fill="#000" d="${mouth.join('')}"/>` : '',
        `</mask>`,
        `<path class="m-body" d="${body(d.body)}" mask="url(#m-face)"/>`,
      ]
        .filter(Boolean)
        .join('\n');
  // legs and the hat sit in wrapper groups without transforms, so CSS can move
  // them (stepping, tapping, tossing) on top of the pose baked into the art
  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" color="${MASCOT_COLOR}" fill="currentColor" data-state="${state}">`,
    title ? `<title>Atelier mascot, ${state}</title>` : '',
    `<g class="m-anim">`,
    `<g class="m-fig"${t(d.fig)}>`,
    `<g class="m-legs"><g class="m-step-l"><path class="m-leg-l" d="${lg.l.d}"${t(lg.l.transform)}/></g><g class="m-step-r"><path class="m-leg-r" d="${lg.r.d}"${t(lg.r.transform)}/></g></g>`,
    `<g class="m-top"${t(d.top)}>`,
    `<g class="m-sway">`,
    `<g class="m-hat"><path class="m-beret" d="${b.d}"${t(b.transform)}/></g>`,
    bodyPath,
    `</g>`,
    `</g>`,
    d.fx && !small ? `<g class="m-fx">${d.fx.join('')}</g>` : '',
    `</g>`,
    `</g>`,
    `</svg>`,
  ];
  return parts.filter(Boolean).join('\n') + '\n';
}

// ------------------------------------------------------------------ write
const assetDir = join(root, 'src/renderer/assets/mascot');
mkdirSync(assetDir, { recursive: true });
for (const s of STATES) writeFileSync(join(assetDir, `mascot-${s}.svg`), svgFor(s));
// Icons: cropped tight around the figure so it fills the tile.
writeFileSync(join(root, 'build/icon.svg'), svgFor('default', { viewBox: '6 5 52 54', title: false, icon: true }));
writeFileSync(join(root, 'build/icon-small.svg'), svgFor('default', { viewBox: '9 8 46 50', title: false, icon: true, small: true }));
console.log(`mascot: wrote ${STATES.length} states + 2 icon sources`);
