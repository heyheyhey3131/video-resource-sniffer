// Offline browser regression test for the built-in video preview modal,
// covering modern Edge, fractional DPR, and simulated legacy WebViews
// (no dvh/dvw, no CSS custom properties, no min(), no showModal(), long titles).
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');

function loadPuppeteer() {
    const candidates = [
        process.cwd(),
        path.join(process.env.APPDATA || '', 'npm', 'node_modules'),
        path.join(process.env.APPDATA || '', 'npm', 'node_modules', 'md-to-pdf', 'node_modules')
    ].filter(Boolean);
    for (const dir of candidates) {
        try {
            return require(require.resolve('puppeteer-core', { paths: [dir] }));
        } catch (_) {}
    }
    return require('puppeteer-core');
}

const puppeteer = loadPuppeteer();
const repoRoot = path.resolve(__dirname, '..');
const scriptPath = path.join(repoRoot, '视频资源嗅探下载.user.js');
const samplePath = path.join(__dirname, '.local', 'x126', 'source.mp4');
const rawScript = fs.readFileSync(scriptPath, 'utf8').replace("mode: 'closed'", "mode: 'open'");

assert.ok(fs.existsSync(samplePath), `Missing local sample video: ${samplePath}`);
const mp4Bytes = fs.readFileSync(samplePath);

function analyzePngSideBlack(pngPath) {
    const probe = JSON.parse(execFileSync('ffprobe', [
        '-v', 'error', '-show_streams', '-of', 'json', pngPath
    ], { encoding: 'utf8' }));
    const { width: w, height: h } = probe.streams[0];
    const rgb = execFileSync('ffmpeg', [
        '-v', 'error', '-i', pngPath, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'
    ], { maxBuffer: 64 << 20 });
    // Inspect middle 50% vertical band to avoid rounded corners / bottom native controls gradient.
    const y0 = Math.floor(h * 0.15);
    const y1 = Math.floor(h * 0.65);
    const isBlackCol = x => {
        let dark = 0;
        let total = 0;
        for (let y = y0; y < y1; y++) {
            const idx = (y * w + x) * 3;
            if (rgb[idx] <= 10 && rgb[idx + 1] <= 10 && rgb[idx + 2] <= 10) dark++;
            total++;
        }
        return total > 0 && dark / total >= 0.95;
    };
    let leftBlack = 0;
    while (leftBlack < w && isBlackCol(leftBlack)) leftBlack++;
    let rightBlack = 0;
    while (rightBlack < w && isBlackCol(w - 1 - rightBlack)) rightBlack++;
    return { w, h, leftBlack, rightBlack };
}

async function inspectPlayer(page) {
    return page.evaluate(() => {
        const root = document.querySelector('[data-video-resource-sniffer]').shadowRoot;
        const d = root.querySelector('.vrd-player-dialog');
        const hdr = root.querySelector('.vrd-player-header');
        const wrap = root.querySelector('.vrd-player-wrap');
        const v = root.querySelector('.vrd-player-video');
        const btn = root.querySelector('.vrd-player-mode-button');
        const dr = d.getBoundingClientRect();
        const hr = hdr.getBoundingClientRect();
        const wr = wrap.getBoundingClientRect();
        const vr = v.getBoundingClientRect();
        const ratio = v.videoWidth && v.videoHeight ? v.videoWidth / v.videoHeight : 16 / 9;
        const fit = getComputedStyle(v).objectFit;
        let contentW = vr.width;
        if (fit === 'contain' && vr.width / vr.height > ratio) contentW = vr.height * ratio;
        return {
            vp: [innerWidth, innerHeight],
            fitMode: d.dataset.fitMode,
            btnText: btn.textContent,
            fit,
            videoNatural: [v.videoWidth, v.videoHeight],
            dialog: { x: dr.x, y: dr.y, w: dr.width, h: dr.height, right: dr.right, bottom: dr.bottom },
            headerH: hr.height,
            wrap: { x: wr.x, y: wr.y, w: wr.width, h: wr.height },
            video: { w: vr.width, h: vr.height, bottom: vr.bottom },
            calcSideGap: Math.max(0, (wr.width - contentW) / 2),
            clippedBottom: Math.max(0, vr.bottom - dr.bottom)
        };
    });
}

async function runProfile(browser, tmpDir, name, {
    scriptTransform = s => s,
    urlPath = '/index.mp4',
    viewports,
    dpr = 1,
    delayMediaMs = 0,
    testToggle = false
}) {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.setRequestInterception(true);
    page.on('request', req => {
        const u = new URL(req.url());
        if (u.pathname === '/') {
            return req.respond({
                contentType: 'text/html; charset=utf-8',
                body: `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>NivalReyes on X: extremely long page title designed to test header overflow on narrow Android WebViews 0123456789</title></head><body><video muted preload="none" src="${urlPath}"></video></body></html>`
            });
        }
        if (u.pathname === urlPath) {
            setTimeout(() => {
                req.respond({ contentType: 'video/mp4', body: mp4Bytes }).catch(() => {});
            }, delayMediaMs);
            return;
        }
        return req.abort();
    });

    await page.setViewport({ width: viewports[0][0], height: viewports[0][1], deviceScaleFactor: dpr });
    await page.evaluateOnNewDocument(scriptTransform(rawScript));
    await page.goto('https://regress.test/');
    await page.waitForFunction(() => document.querySelector('[data-video-resource-sniffer]'));
    await page.evaluate(() => {
        const root = document.querySelector('[data-video-resource-sniffer]').shadowRoot;
        root.querySelector('.vrd-fab').click();
        const btn = [...root.querySelectorAll('.vrd-resource button')].find(b => b.textContent.includes('在线播放'));
        if (!btn) throw new Error('Play button missing');
        btn.click();
    });

    if (delayMediaMs > 0) {
        await wait(80);
        const pre = await inspectPlayer(page);
        assert.equal(pre.videoNatural[0], 0, 'expected metadata not loaded yet');
        assert.ok(Math.abs(pre.wrap.w / pre.wrap.h - 16 / 9) < 0.05,
            `${name}: initial fallback ratio should be ~16:9, got ${pre.wrap.w}x${pre.wrap.h}`);
    }

    await page.waitForFunction(() => {
        const v = document.querySelector('[data-video-resource-sniffer]').shadowRoot.querySelector('.vrd-player-video');
        return v && v.videoWidth === 544 && v.videoHeight === 428 && v.readyState >= 2;
    }, { timeout: 10000 });

    await page.evaluate(async () => {
        const v = document.querySelector('[data-video-resource-sniffer]').shadowRoot.querySelector('.vrd-player-video');
        v.pause();
        v.currentTime = 0.5;
        await new Promise(r => v.addEventListener('seeked', r, { once: true }));
    });

    for (const [w, h] of viewports) {
        await page.setViewport({ width: w, height: h, deviceScaleFactor: dpr });
        await wait(120);
        const info = await inspectPlayer(page);
        assert.equal(info.fitMode, 'contain', `${name} ${w}x${h}: expected contain mode`);
        assert.equal(info.fit, 'contain');
        assert.ok(info.dialog.w <= 860.5 && info.dialog.w <= w + 0.5,
            `${name} ${w}x${h}: dialog width overflow ${info.dialog.w}`);
        assert.ok(info.dialog.h <= h + 0.5,
            `${name} ${w}x${h}: dialog height overflow ${info.dialog.h}`);
        assert.ok(Math.abs(info.wrap.w - info.video.w) < 0.5 && Math.abs(info.wrap.h - info.video.h) < 0.5,
            `${name} ${w}x${h}: wrap/video size mismatch`);
        assert.ok(info.calcSideGap < 0.5, `${name} ${w}x${h}: calcSideGap=${info.calcSideGap}`);
        assert.ok(info.clippedBottom < 0.5, `${name} ${w}x${h}: clippedBottom=${info.clippedBottom}`);
        assert.ok(Math.abs(info.video.w / info.video.h - 544 / 428) < 0.015,
            `${name} ${w}x${h}: aspect ratio mismatch ${info.video.w}x${info.video.h}`);

        const png = path.join(tmpDir, `${name.replace(/[^a-z0-9]+/gi, '_')}-${w}x${h}.png`);
        await page.screenshot({
            path: png,
            clip: {
                x: Math.max(0, info.wrap.x),
                y: Math.max(0, info.wrap.y),
                width: Math.min(w - Math.max(0, info.wrap.x), info.wrap.w),
                height: Math.min(h - Math.max(0, info.wrap.y), info.wrap.h)
            }
        });
        const px = analyzePngSideBlack(png);
        assert.equal(px.leftBlack, 0, `${name} ${w}x${h}: leftBlack=${px.leftBlack}px (${px.w}x${px.h})`);
        assert.equal(px.rightBlack, 0, `${name} ${w}x${h}: rightBlack=${px.rightBlack}px (${px.w}x${px.h})`);
        console.log(`[PASS] ${name} ${w}x${h} (dpr=${dpr}): dialog=${info.dialog.w.toFixed(1)}x${info.dialog.h.toFixed(1)} video=${info.video.w.toFixed(0)}x${info.video.h.toFixed(0)} px=${px.w}x${px.h} black=${px.leftBlack}/${px.rightBlack} clip=${info.clippedBottom.toFixed(1)}`);

        if (testToggle) {
            await page.evaluate(() => {
                document.querySelector('[data-video-resource-sniffer]').shadowRoot
                    .querySelector('.vrd-player-mode-button').click();
            });
            await wait(120);
            const cover = await inspectPlayer(page);
            assert.equal(cover.fitMode, 'cover');
            assert.equal(cover.fit, 'cover');
            assert.equal(cover.btnText, '填充画面');
            assert.ok(cover.dialog.w <= 860.5 && cover.dialog.w <= w + 0.5 && cover.dialog.h <= h + 0.5);
            assert.ok(cover.clippedBottom < 0.5);
            const coverPng = path.join(tmpDir, `${name.replace(/[^a-z0-9]+/gi, '_')}-cover-${w}x${h}.png`);
            await page.screenshot({
                path: coverPng,
                clip: {
                    x: Math.max(0, cover.wrap.x),
                    y: Math.max(0, cover.wrap.y),
                    width: Math.min(w - Math.max(0, cover.wrap.x), cover.wrap.w),
                    height: Math.min(h - Math.max(0, cover.wrap.y), cover.wrap.h)
                }
            });
            const coverPx = analyzePngSideBlack(coverPng);
            assert.equal(coverPx.leftBlack, 0, `${name} cover ${w}x${h}: leftBlack=${coverPx.leftBlack}`);
            assert.equal(coverPx.rightBlack, 0, `${name} cover ${w}x${h}: rightBlack=${coverPx.rightBlack}`);
            console.log(`[PASS] ${name} [cover] ${w}x${h}: dialog=${cover.dialog.w.toFixed(1)}x${cover.dialog.h.toFixed(1)} video=${cover.video.w.toFixed(0)}x${cover.video.h.toFixed(0)} black=${coverPx.leftBlack}/${coverPx.rightBlack}`);

            await page.evaluate(() => {
                document.querySelector('[data-video-resource-sniffer]').shadowRoot
                    .querySelector('.vrd-player-mode-button').click();
            });
            await wait(80);
            const back = await inspectPlayer(page);
            assert.equal(back.fitMode, 'contain');
            assert.equal(back.btnText, '原始比例');
        }
    }

    assert.deepEqual(errors, [], `${name}: unexpected page errors ${errors.join('; ')}`);
    await page.close();
}

function stripLegacyCss(source, { stripDvh = true, stripVar = true, stripMin = true } = {}) {
    return source.replace(/(function createUiStyles\(\)\s*\{\s*return `)([\s\S]*?)(`;\s*\})/, (_, head, css, tail) => {
        let out = css;
        if (stripDvh) out = out.replace(/[a-z-]+\s*:\s*[^;{}]*\d+dv[wh][^;{}]*/gi, '');
        if (stripVar) out = out.replace(/[a-z-]+\s*:\s*[^;{}]*var\([^;{}]*/gi, '');
        if (stripMin) out = out.replace(/[a-z-]+\s*:\s*[^;{}]*\bmin\([^;{}]*/gi, '');
        return head + out + tail;
    });
}

async function main() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vrd-player-regress-'));
    const browser = await puppeteer.launch({
        executablePath: process.env.BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
        headless: true,
        timeout: 20000,
        args: ['--no-sandbox', '--disable-gpu']
    });
    try {
        console.log('Browser:', await browser.version());
        await runProfile(browser, tmpDir, 'modern-dpr1', {
            viewports: [[360, 800], [390, 844], [844, 390], [800, 360], [600, 320], [1280, 720], [1920, 1080]],
            delayMediaMs: 350,
            testToggle: true
        });
        await runProfile(browser, tmpDir, 'modern-dpr275', {
            viewports: [[393, 873], [873, 393], [412, 915], [915, 412]],
            dpr: 2.75
        });
        await runProfile(browser, tmpDir, 'legacy-no-cssvar-nodvh-nomin-longtitle', {
            scriptTransform: s =>
                `(() => { const orig = CSSStyleDeclaration.prototype.setProperty; CSSStyleDeclaration.prototype.setProperty = function(p, ...r) { if (String(p).startsWith('--')) return; return orig.call(this, p, ...r); }; })();\n`
                + stripLegacyCss(s, { stripDvh: true, stripVar: true, stripMin: true }),
            viewports: [[390, 844], [844, 390], [800, 360], [600, 320], [1280, 720]],
            testToggle: true
        });
        await runProfile(browser, tmpDir, 'legacy-no-showModal', {
            scriptTransform: s => 'HTMLDialogElement.prototype.showModal = undefined;\n' + s,
            viewports: [[390, 844], [844, 390]]
        });

        // Verify visualViewport shrink (e.g. mobile browser toolbar / soft keyboard) recalculates player height
        {
            const page = await browser.newPage();
            await page.setRequestInterception(true);
            page.on('request', req => {
                const u = new URL(req.url());
                if (u.pathname === '/') {
                    return req.respond({
                        contentType: 'text/html; charset=utf-8',
                        body: '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><video muted src="/clip.mp4"></video>'
                    });
                }
                if (u.pathname === '/clip.mp4') return req.respond({ contentType: 'video/mp4', body: mp4Bytes });
                return req.abort();
            });
            await page.setViewport({ width: 844, height: 600 });
            await page.evaluateOnNewDocument(`
                (() => {
                    const listeners = new Set();
                    let vvW = 844, vvH = 600;
                    Object.defineProperty(window, '__setMockVV', {
                        value(w, h) {
                            vvW = w; vvH = h;
                            for (const fn of listeners) fn();
                        }
                    });
                    Object.defineProperty(window, 'visualViewport', {
                        configurable: true,
                        get() {
                            return {
                                width: vvW,
                                height: vvH,
                                addEventListener(t, fn) { if (t === 'resize') listeners.add(fn); },
                                removeEventListener(t, fn) { if (t === 'resize') listeners.delete(fn); }
                            };
                        }
                    });
                })();
            `);
            await page.evaluateOnNewDocument(rawScript);
            await page.goto('https://regress.test/');
            await page.waitForFunction(() => document.querySelector('video')?.videoWidth === 544);
            await page.evaluate(() => {
                const root = document.querySelector('[data-video-resource-sniffer]').shadowRoot;
                root.querySelector('.vrd-fab').click();
                [...root.querySelectorAll('.vrd-resource button')].find(b => b.textContent.includes('在线播放')).click();
            });
            await page.waitForFunction(() => {
                const v = document.querySelector('[data-video-resource-sniffer]').shadowRoot.querySelector('.vrd-player-video');
                return v && v.videoWidth === 544 && v.readyState >= 2;
            });
            const before = await inspectPlayer(page);
            await page.evaluate(() => window.__setMockVV(844, 340));
            await wait(80);
            const after = await inspectPlayer(page);
            assert.ok(after.dialog.h <= 340 && after.dialog.h < before.dialog.h,
                `visualViewport shrink failed: before=${before.dialog.h}, after=${after.dialog.h}`);
            assert.ok(after.calcSideGap < 0.5 && after.clippedBottom < 0.5);
            assert.ok(Math.abs(after.video.w / after.video.h - 544 / 428) < 0.015);
            console.log(`[PASS] visualViewport-shrink: ${before.dialog.w.toFixed(0)}x${before.dialog.h.toFixed(0)} -> ${after.dialog.w.toFixed(0)}x${after.dialog.h.toFixed(0)} (video=${after.video.w.toFixed(0)}x${after.video.h.toFixed(0)})`);
            await page.close();
        }
        console.log('ALL PLAYER REGRESSION CHECKS PASSED');
    } finally {
        await browser.close();
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
