const puppeteer = require('puppeteer');

(async () => {
  const browser = await puppeteer.launch({
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--use-gl=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  const errors = [];
  const logs = [];
  page.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`));
  page.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message));
  page.on('requestfailed', (r) => errors.push('REQFAIL: ' + r.url() + ' ' + (r.failure()?.errorText || '')));

  await page.goto('http://127.0.0.1:5173/', { waitUntil: 'networkidle2', timeout: 30000 });
  await new Promise((r) => setTimeout(r, 1500));

  // click Play
  await page.evaluate(() => document.getElementById('play-btn').click());
  await new Promise((r) => setTimeout(r, 4000));

  // probe game state
  const probe = await page.evaluate(() => {
    const g = window.game;
    if (!g) return { ok: false, reason: 'no game' };
    return {
      ok: true,
      towns: g.towns.length,
      npcs: g.npcs.length,
      enemies: g.enemies.length,
      playerY: g.player.group.position.y.toFixed(2),
      sceneChildren: g.scene.children.length,
      rendererCalls: g.renderer.info.render.calls,
      triangles: g.renderer.info.render.triangles,
      hp: g.state.hp,
      place: g.curPlace,
    };
  });

  await page.screenshot({ path: '/tmp/worldline.png' });

  console.log('=== PROBE ===');
  console.log(JSON.stringify(probe, null, 2));
  console.log('=== ERRORS (' + errors.length + ') ===');
  errors.slice(0, 20).forEach((e) => console.log(e));
  console.log('=== CONSOLE (last 15) ===');
  logs.slice(-15).forEach((l) => console.log(l));

  await browser.close();
  process.exit(errors.length ? 1 : 0);
})();
