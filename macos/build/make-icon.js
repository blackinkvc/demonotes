/**
 * 把 icon.svg 渲染成 1024×1024 的 PNG，再切出 macOS 需要的整套 iconset。
 * 用 Chromium 渲染是为了拿到和界面一致的抗锯齿效果，sips 只负责缩放。
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { chromium } = require('playwright');

const BUILD = __dirname;
const svg = fs.readFileSync(path.join(BUILD, 'icon.svg'), 'utf8');

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({
    viewport: { width: 1024, height: 1024 },
    deviceScaleFactor: 1,
  });
  // 透明底，让 SVG 里的圆角自己决定形状
  await page.setContent(
    `<html><body style="margin:0;background:transparent">${svg}</body></html>`,
    { waitUntil: 'load' }
  );
  const master = path.join(BUILD, 'icon-1024.png');
  await page.locator('svg').screenshot({ path: master, omitBackground: true });
  await browser.close();
  console.log('主图已渲染:', master, fs.statSync(master).size + 'B');

  // macOS iconset：每个尺寸都要 1x 与 2x
  const iconset = path.join(BUILD, 'AppIcon.iconset');
  fs.rmSync(iconset, { recursive: true, force: true });
  fs.mkdirSync(iconset, { recursive: true });

  const sizes = [16, 32, 64, 128, 256, 512, 1024];
  for (const s of sizes) {
    const out = path.join(iconset, `icon_${s}x${s}.png`);
    execFileSync('sips', ['-z', String(s), String(s), master, '--out', out], { stdio: 'ignore' });
  }
  // iconutil 只认 Apple 规定的命名，从上面的方块图派生出标准名字
  const alias = [
    ['icon_16x16.png', 16], ['icon_16x16@2x.png', 32],
    ['icon_32x32.png', 32], ['icon_32x32@2x.png', 64],
    ['icon_128x128.png', 128], ['icon_128x128@2x.png', 256],
    ['icon_256x256.png', 256], ['icon_256x256@2x.png', 512],
    ['icon_512x512.png', 512], ['icon_512x512@2x.png', 1024],
  ];
  for (const [name, size] of alias) {
    fs.copyFileSync(path.join(iconset, `icon_${size}x${size}.png`), path.join(iconset, name));
  }
  // 清掉派生出标准名之后多余的方块文件，避免 iconutil 报未知条目
  for (const s of sizes) {
    const f = path.join(iconset, `icon_${s}x${s}.png`);
    if (!alias.some(([n]) => n === `icon_${s}x${s}.png`)) fs.rmSync(f, { force: true });
  }

  const icns = path.join(BUILD, 'AppIcon.icns');
  execFileSync('iconutil', ['-c', 'icns', iconset, '-o', icns], { stdio: 'inherit' });
  console.log('已生成:', icns, fs.statSync(icns).size + 'B');
})();
