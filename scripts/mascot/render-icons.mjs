// Rasterises the mascot app icon into build/icon.png (1024 px) and
// build/icon.ico (16, 24, 32, 48, 64, 128, 256). Uses Electron's Chromium, so
// no extra dependency is needed. Run after build-mascot.mjs:
//
//   npm run icons
//   (on Linux without a display: xvfb-run -a npm run icons)
//
// 16 and 24 px use build/icon-small.svg, a variant with larger eyes and no
// extra marks so the face survives at that size.
import { app, BrowserWindow } from 'electron';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const big = readFileSync(join(root, 'build/icon.svg'), 'utf8');
const small = readFileSync(join(root, 'build/icon-small.svg'), 'utf8');
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];

/** ICO container with PNG-compressed entries (supported since Windows Vista, same as the previous icon). */
function ico(pngs) {
  const header = Buffer.alloc(6 + 16 * pngs.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(pngs.length, 4);
  let offset = header.length;
  pngs.forEach(({ size, data }, i) => {
    const e = 6 + 16 * i;
    header.writeUInt8(size >= 256 ? 0 : size, e);
    header.writeUInt8(size >= 256 ? 0 : size, e + 1);
    header.writeUInt8(0, e + 2);
    header.writeUInt8(0, e + 3);
    header.writeUInt16LE(1, e + 4);
    header.writeUInt16LE(32, e + 6);
    header.writeUInt32LE(data.length, e + 8);
    header.writeUInt32LE(offset, e + 12);
    offset += data.length;
  });
  return Buffer.concat([header, ...pngs.map((p) => p.data)]);
}

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { offscreen: true } });
  await win.loadURL('data:text/html,<!doctype html><title>icons</title>');
  // give each job an explicit pixel box from the viewBox, so the image decodes at the right aspect
  const sized = (svg, size) => {
    const [, , vw, vh] = svg.match(/viewBox="([^"]+)"/)[1].split(/\s+/).map(Number);
    const k = size / Math.max(vw, vh);
    return { svg: svg.replace('<svg ', `<svg width="${vw * k}" height="${vh * k}" `), w: vw * k, h: vh * k };
  };
  const jobs = [1024, ...ICO_SIZES].map((size) => ({ size, ...sized(size <= 24 ? small : big, size) }));
  const out = await win.webContents.executeJavaScript(`(async () => {
    const jobs = ${JSON.stringify(jobs)};
    const res = [];
    for (const { size, svg, w, h } of jobs) {
      const img = new Image();
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
      await img.decode();
      const c = document.createElement('canvas');
      c.width = c.height = size;
      const g = c.getContext('2d');
      g.imageSmoothingQuality = 'high';
      // centre the figure in the square
      g.drawImage(img, (size - w) / 2, (size - h) / 2, w, h);
      res.push({ size, b64: c.toDataURL('image/png').split(',')[1] });
    }
    return res;
  })()`);
  const pngs = out.map(({ size, b64 }) => ({ size, data: Buffer.from(b64, 'base64') }));
  writeFileSync(join(root, 'build/icon.png'), pngs[0].data);
  writeFileSync(join(root, 'build/icon.ico'), ico(pngs.slice(1)));
  console.log(`icons: build/icon.png (1024) and build/icon.ico (${ICO_SIZES.join(', ')})`);
  app.quit();
});
