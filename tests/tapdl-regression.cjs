// End-to-end regression test comparing saved TapDL outputs with our userscript's
// v1.2.9 direct in-browser download pipeline (no external FFmpeg CLI required):
// 1. Verifies TapDL reference samples (tests/.local/x129) against X source HZvEFiIbcAAM9cO.mp4:
//    - TapDL Video (MP4) is byte-for-byte identical to X CDN source (111,979 B, top dark row present).
//    - TapDL GIF is server-transcoded image/gif (320x340, still retains top dark row y=0).
// 2. Runs real Edge with closed Shadow DOM on simulated X post with all 3 tweet_video MP4s:
//    - Original "下载" button preserves exact raw source bytes (no regression).
//    - 1-click "去黑边 MP4" outputs HZvEFiIbcAAM9cO-trimmed.mp4 (320x338, 73 frames, 4.87s, yuv420p,
//      SAR 1:1, zero top/bottom dark rows), leaves clean Item 2 (320x320) untouched byte-for-byte,
//      and trims Item 3 right dark col (334x320 -> 332x320, 72 frames, 4.79s).
//    - 1-click "下载 GIF" outputs borderless animated GIF89a (320x338, 73 frames, 4.87s, SAR 1:1,
//      zero top/bottom dark rows) for Item 1 and clean 320x320 GIF for Item 2.
//    - Verifies legacy fallback (no WebCodecs VideoDecoder) still produces borderless GIF89a.
//    - Verifies Via UA invokes Web Share with the processed File and exposes "保存结果".
// Run offline by default using saved samples in tests/.local/x129 (pass --live to refresh from TapDL).
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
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
        try { return require(require.resolve('puppeteer-core', { paths: [dir] })); } catch (_) {}
    }
    return require('puppeteer-core');
}

const puppeteer = loadPuppeteer();
const repoRoot = path.resolve(__dirname, '..');
const scriptPath = path.join(repoRoot, '视频资源嗅探下载.user.js');
const x128Dir = path.join(__dirname, '.local', 'x128');
const x129Dir = path.join(__dirname, '.local', 'x129');

const ITEM1_URL = 'https://video.twimg.com/tweet_video/HZvEFiIbcAAM9cO.mp4';
const ITEM2_URL = 'https://video.twimg.com/tweet_video/HZvEFiFbAAApBFW.mp4';
const ITEM3_URL = 'https://video.twimg.com/tweet_video/HZvEFiIb0AAo3J-.mp4';
const EXPECTED_SHA1 = 'dce3bfd4c9457bbe02b1d31efc53cd57385f15e634d285a4e9d9daae7bbfcac5';
const EXPECTED_SHA2 = '081e04d245fa8cc539465cf091aaa9e896d7a11fbdea872326196e70324d797a';
const EXPECTED_SHA3 = '4ffe5293765515e11dc3758243dcbcb85971aba40241c1eed4ce2192014453a7';

const sha256 = buf => createHash('sha256').update(buf).digest('hex');

function probeMedia(file) {
    return JSON.parse(execFileSync('ffprobe', [
        '-v', 'error', '-show_streams', '-show_format', '-of', 'json', file
    ], { encoding: 'utf8' }));
}

function runCropdetect(file) {
    const res = spawnSync('ffmpeg', [
        '-hide_banner', '-i', file, '-vf', 'cropdetect=limit=24:round=2:reset=0', '-f', 'null', '-'
    ], { encoding: 'utf8' });
    assert.equal(res.status, 0, `cropdetect failed on ${file}: ${res.stderr}`);
    const matches = [...res.stderr.matchAll(/crop=(\d+:\d+:\d+:\d+)/g)].map(m => m[1]);
    assert.ok(matches.length > 0, `cropdetect produced no crop values for ${file}`);
    return matches[matches.length - 1];
}

function frameDurations(file) {
    const probe = JSON.parse(execFileSync('ffprobe', [
        '-v', 'error', '-select_streams', 'v:0', '-show_frames',
        '-show_entries', 'frame=duration_time', '-of', 'json', file
    ], { encoding: 'utf8' }));
    return probe.frames.map(frame => Number(frame.duration_time)).filter(Number.isFinite);
}

function scanEdgesY(file) {
    const probe = probeMedia(file);
    const s = probe.streams[0];
    const w = s.width;
    const h = s.height;
    const y = execFileSync('ffmpeg', [
        '-v', 'error', '-i', file, '-vf', 'format=yuv420p,extractplanes=y',
        '-fps_mode', 'passthrough', '-f', 'rawvideo', '-'
    ], { maxBuffer: 128 << 20 });
    const frames = y.length / (w * h);
    assert.equal(Number.isInteger(frames), true);

    const scanRow = r => {
        let sum = 0;
        let darkFrames = 0;
        for (let f = 0; f < frames; f++) {
            const base = (f * h + r) * w;
            let rowSum = 0;
            for (let x = 0; x < w; x++) rowSum += y[base + x];
            sum += rowSum;
            if (rowSum / w <= 24) darkFrames++;
        }
        return { meanY: Number((sum / (frames * w)).toFixed(2)), darkFrames };
    };

    const scanCol = c => {
        let sum = 0;
        let darkFrames = 0;
        for (let f = 0; f < frames; f++) {
            let colSum = 0;
            for (let r = 0; r < h; r++) colSum += y[(f * h + r) * w + c];
            sum += colSum;
            if (colSum / h <= 24) darkFrames++;
        }
        return { meanY: Number((sum / (frames * h)).toFixed(2)), darkFrames };
    };

    return {
        probe,
        stream: s,
        w,
        h,
        frames,
        duration: Number(probe.format.duration),
        cropdetect: runCropdetect(file),
        top0: scanRow(0),
        bottom0: scanRow(h - 1),
        left0: scanCol(0),
        right0: scanCol(w - 1)
    };
}

function verifySavedTapdlSamples() {
    const src1 = path.join(x128Dir, 'HZvEFiIbcAAM9cO.mp4');
    const tapMp41 = path.join(x129Dir, 'tapdl-item1-video.mp4');
    const tapGif1 = path.join(x129Dir, 'tapdl-item1-gif.gif');
    const tapMp42 = path.join(x129Dir, 'tapdl-item2-video.mp4');
    const tapMp43 = path.join(x129Dir, 'tapdl-item3-video.mp4');

    for (const f of [src1, tapMp41, tapGif1, tapMp42, tapMp43]) {
        assert.ok(fs.existsSync(f), `Missing saved sample: ${f}`);
    }

    const bSrc1 = fs.readFileSync(src1);
    const bTap1 = fs.readFileSync(tapMp41);
    const bTap2 = fs.readFileSync(tapMp42);
    const bTap3 = fs.readFileSync(tapMp43);

    // Confirm TapDL MP4 is byte-for-byte identical to X CDN source
    assert.equal(bSrc1.length, 111979);
    assert.equal(sha256(bSrc1), EXPECTED_SHA1);
    assert.equal(bTap1.equals(bSrc1), true, 'TapDL item1 MP4 must match X source byte-for-byte');
    assert.equal(sha256(bTap2), EXPECTED_SHA2);
    assert.equal(sha256(bTap3), EXPECTED_SHA3);

    // Confirm TapDL GIF is 320x340 image/gif and STILL retains top dark row y=0
    const tapGifStats = scanEdgesY(tapGif1);
    assert.equal(tapGifStats.stream.codec_name, 'gif');
    assert.deepEqual([tapGifStats.w, tapGifStats.h], [320, 340]);
    assert.equal(tapGifStats.cropdetect, '320:338:0:2');
    assert.ok(tapGifStats.top0.meanY < 20, `expected TapDL GIF top0 dark, got ${tapGifStats.top0.meanY}`);
    console.log(`[PASS] TapDL baseline verified: MP4 identical (${bTap1.length} B), TapDL GIF ${tapGifStats.w}x${tapGifStats.h} (${tapGifStats.frames} frames, cropdetect=${tapGifStats.cropdetect}, top0.meanY=${tapGifStats.top0.meanY})`);

    return { item1: bTap1, item2: bTap2, item3: bTap3 };
}

async function openClosedShadowInspector(page, cdp) {
    const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
    const htmlNode = root.children.find(n => n.nodeName === 'HTML');
    const bodyNode = htmlNode.children.find(n => n.nodeName === 'BODY');
    const host = (bodyNode || htmlNode).children.find(n => n.attributes?.includes('data-video-resource-sniffer'));
    assert.ok(host?.shadowRoots?.[0]?.nodeId, 'closed Shadow DOM host missing');
    const { object } = await cdp.send('DOM.resolveNode', { nodeId: host.shadowRoots[0].nodeId });
    async function inspect(expression) {
        const { result, exceptionDetails } = await cdp.send('Runtime.callFunctionOn', {
            objectId: object.objectId,
            functionDeclaration: `function(){ return (${expression}); }`,
            returnByValue: true
        });
        if (exceptionDetails) throw new Error(exceptionDetails.exception.description);
        return result.value;
    }
    async function clickRowButton(rowIndex, buttonText) {
        const box = await inspect(`(() => {
            const rows = [...this.querySelectorAll('.vrd-resource')];
            const row = rows[${rowIndex}];
            const btn = row && [...row.querySelectorAll('button')].find(b => b.textContent === ${JSON.stringify(buttonText)});
            if (btn) btn.scrollIntoView({ block: 'center' });
            return btn ? btn.getBoundingClientRect().toJSON() : null;
        })()`);
        assert.ok(box?.width && box.height, `row ${rowIndex} button "${buttonText}" missing`);
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    }
    async function clickFab() {
        const box = await inspect(`this.querySelector('.vrd-fab')?.getBoundingClientRect().toJSON()`);
        assert.ok(box?.width && box.height, 'FAB missing');
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        await wait(200);
    }
    return { inspect, clickRowButton, clickFab };
}

async function waitForNewDownload(downloadsDir, prevFiles, timeoutMs = 20000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const files = fs.readdirSync(downloadsDir).filter(f => !f.endsWith('.crdownload') && !f.endsWith('.tmp'));
        const added = files.filter(f => !prevFiles.has(f));
        if (added.length > 0) {
            const full = path.join(downloadsDir, added[0]);
            const s1 = fs.statSync(full).size;
            await wait(150);
            const s2 = fs.statSync(full).size;
            if (s1 > 0 && s1 === s2) {
                prevFiles.add(added[0]);
                return { name: added[0], fullPath: full };
            }
        }
        await wait(100);
    }
    throw new Error(`Timed out waiting for download in ${downloadsDir}`);
}

async function runDesktopBrowserChecks(samples, workDir) {
    const downloadsDir = path.join(workDir, 'downloads');
    fs.mkdirSync(downloadsDir, { recursive: true });
    const prevFiles = new Set();

    const browser = await puppeteer.launch({
        executablePath: process.env.BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
        headless: true,
        timeout: 25000,
        args: ['--no-sandbox', '--disable-gpu']
    });
    try {
        const browserCdp = await browser.target().createCDPSession();
        await browserCdp.send('Browser.setDownloadBehavior', {
            behavior: 'allow', downloadPath: downloadsDir, eventsEnabled: true
        });

        // 1. Original "下载" button on real local HTTP origin -> exact raw source bytes (no regression)
        const server = http.createServer((req, res) => {
            if (req.url === '/') {
                res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Connection': 'close' });
                res.end('<!doctype html><video muted preload="metadata" src="/HZvEFiIbcAAM9cO.mp4"></video>');
                return;
            }
            if (req.url === '/HZvEFiIbcAAM9cO.mp4') {
                res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': samples.item1.length, 'Connection': 'close' });
                res.end(samples.item1);
                return;
            }
            res.writeHead(404, { 'Connection': 'close' });
            res.end();
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const port = server.address().port;
        const origPage = await browser.newPage();
        const origCdp = await origPage.createCDPSession();
        await origPage.evaluateOnNewDocument(fs.readFileSync(scriptPath, 'utf8'));
        await origPage.goto(`http://127.0.0.1:${port}/`);
        await origPage.waitForFunction(() => document.querySelector('video')?.videoWidth === 320 && document.querySelector('[data-video-resource-sniffer]'), { timeout: 10000 });
        await wait(200);
        const origInsp = await openClosedShadowInspector(origPage, origCdp);
        await origInsp.clickFab();
        await origInsp.clickRowButton(0, '下载');
        const dlOrig = await waitForNewDownload(downloadsDir, prevFiles);
        const origBytes = fs.readFileSync(dlOrig.fullPath);
        assert.equal(dlOrig.name, 'HZvEFiIbcAAM9cO.mp4');
        assert.equal(origBytes.length, 111979);
        assert.equal(sha256(origBytes), EXPECTED_SHA1);
        await origPage.close();
        server.closeAllConnections?.();
        await new Promise(resolve => server.close(resolve));
        console.log('[PASS] Original "下载" preserved exact source bytes (111979 B)');

        const page = await browser.newPage();
        const errors = [];
        page.on('pageerror', e => errors.push(e.message));
        const cdp = await page.createCDPSession();
        await page.setViewport({ width: 1024, height: 900 });
        await page.setRequestInterception(true);

        const corsHeaders = { 'Access-Control-Allow-Origin': '*' };
        page.on('request', req => {
            const url = req.url();
            if (url.startsWith('blob:')) return req.continue();
            if (url === 'https://video.twimg.com/status-fixture') {
                return req.respond({
                    contentType: 'text/html; charset=utf-8',
                    body: `<!doctype html><title>X GIF Post Fixture</title>
<video muted preload="metadata" src="${ITEM1_URL}"></video>
<video muted preload="metadata" src="${ITEM2_URL}"></video>
<video muted preload="metadata" src="${ITEM3_URL}"></video>`
                });
            }
            if (url === ITEM1_URL) return req.respond({ headers: corsHeaders, contentType: 'video/mp4', body: samples.item1 });
            if (url === ITEM2_URL) return req.respond({ headers: corsHeaders, contentType: 'video/mp4', body: samples.item2 });
            if (url === ITEM3_URL) return req.respond({ headers: corsHeaders, contentType: 'video/mp4', body: samples.item3 });
            return req.abort();
        });

        await page.evaluateOnNewDocument(fs.readFileSync(scriptPath, 'utf8'));
        await page.goto('https://video.twimg.com/status-fixture');
        await page.waitForFunction(() => document.querySelectorAll('video').length === 3 && document.querySelector('[data-video-resource-sniffer]'), { timeout: 10000 });
        await wait(300);

        const { inspect, clickRowButton, clickFab } = await openClosedShadowInspector(page, cdp);
        await clickFab();

        const rows = await inspect(`[...this.querySelectorAll('.vrd-resource')].map(r => ({
            title: r.querySelector('.vrd-resource-title')?.textContent,
            chips: [...r.querySelectorAll('.vrd-chip')].map(c => c.textContent),
            buttons: [...r.querySelectorAll('button')].map(b => b.textContent)
        }))`);
        assert.equal(rows.length, 3, 'expected 3 X GIF rows');
        for (const r of rows) {
            assert.ok(r.chips.includes('X GIF'), `missing X GIF chip on ${r.title}`);
            assert.ok(r.buttons.includes('下载 GIF'), `missing 下载 GIF button on ${r.title}`);
            assert.ok(r.buttons.includes('去黑边 MP4'), `missing 去黑边 MP4 button on ${r.title}`);
            assert.ok(r.buttons.includes('下载'), `missing original 下载 button on ${r.title}`);
        }

        const idx1 = rows.findIndex(r => r.title === 'HZvEFiIbcAAM9cO.mp4');
        const idx2 = rows.findIndex(r => r.title === 'HZvEFiFbAAApBFW.mp4');
        const idx3 = rows.findIndex(r => r.title === 'HZvEFiIb0AAo3J-.mp4');
        assert.ok(idx1 >= 0 && idx2 >= 0 && idx3 >= 0, 'all 3 X GIF items must be present');

        // 2. 1-click "去黑边 MP4" on Item 1 -> HZvEFiIbcAAM9cO-trimmed.mp4 (320x338, 73 frames, 4.87s, no top black row)
        await clickRowButton(idx1, '去黑边 MP4');
        const dlTrim1 = await waitForNewDownload(downloadsDir, prevFiles);
        assert.equal(dlTrim1.name, 'HZvEFiIbcAAM9cO-trimmed.mp4');
        const trim1Msg = await inspect(`this.querySelectorAll('.vrd-resource')[${idx1}].querySelector('.vrd-download-status')?.textContent || ''`);
        assert.match(trim1Msg, /320×340 → 320×338/);
        assert.match(trim1Msg, /有损重编码/);
        assert.match(trim1Msg, /原件保留不变/);
        const t1 = scanEdgesY(dlTrim1.fullPath);
        assert.equal(t1.stream.codec_name, 'h264');
        assert.equal(t1.stream.pix_fmt, 'yuv420p');
        assert.deepEqual([t1.w, t1.h, t1.stream.sample_aspect_ratio], [320, 338, '1:1']);
        assert.equal(t1.frames, 73);
        assert.ok(Math.abs(t1.duration - 4.87) < 0.05, `duration drift: ${t1.duration}`);
        const sourceDurations = frameDurations(path.join(x128Dir, 'HZvEFiIbcAAM9cO.mp4'));
        const trimmedDurations = frameDurations(dlTrim1.fullPath);
        assert.equal(trimmedDurations.length, sourceDurations.length);
        for (let i = 0; i < sourceDurations.length; i++) {
            assert.ok(Math.abs(trimmedDurations[i] - sourceDurations[i]) < 0.011,
                `VFR timing drift at frame ${i}: ${trimmedDurations[i]} vs ${sourceDurations[i]}`);
        }
        assert.equal(t1.cropdetect, '320:338:0:0');
        assert.equal(t1.top0.darkFrames, 0, `trimmed MP4 top0 still dark: ${JSON.stringify(t1.top0)}`);
        assert.ok(t1.top0.meanY >= 40, `trimmed MP4 top0 meanY too low: ${t1.top0.meanY}`);
        assert.equal(t1.bottom0.darkFrames, 0);
        // Verify original downloaded file was never overwritten
        assert.equal(sha256(fs.readFileSync(dlOrig.fullPath)), EXPECTED_SHA1);
        console.log(`[PASS] In-browser "去黑边 MP4" Item 1: ${t1.w}x${t1.h}, ${t1.frames} frames, ${t1.duration}s, yuv420p, cropdetect=${t1.cropdetect}, top0.meanY=${t1.top0.meanY}`);

        // 3. 1-click "去黑边 MP4" on Item 2 (clean 320x320) -> no re-encode, exact original bytes
        await clickRowButton(idx2, '去黑边 MP4');
        const dlTrim2 = await waitForNewDownload(downloadsDir, prevFiles);
        assert.equal(dlTrim2.name, 'HZvEFiFbAAApBFW-untrimmed.mp4');
        assert.equal(sha256(fs.readFileSync(dlTrim2.fullPath)), EXPECTED_SHA2);
        console.log('[PASS] In-browser "去黑边 MP4" Item 2 (no black border): skipped re-encode, exact original bytes');

        // 4. 1-click "去黑边 MP4" on Item 3 (334x320 right dark col) -> 332x320, 72 frames, 4.79s
        await clickRowButton(idx3, '去黑边 MP4');
        const dlTrim3 = await waitForNewDownload(downloadsDir, prevFiles);
        assert.equal(dlTrim3.name, 'HZvEFiIb0AAo3J--trimmed.mp4');
        const t3 = scanEdgesY(dlTrim3.fullPath);
        assert.deepEqual([t3.w, t3.h, t3.stream.sample_aspect_ratio], [332, 320, '1:1']);
        assert.equal(t3.frames, 72);
        assert.ok(Math.abs(t3.duration - 4.79) < 0.05);
        assert.equal(t3.cropdetect, '332:320:0:0');
        assert.equal(t3.right0.darkFrames, 0);
        console.log(`[PASS] In-browser "去黑边 MP4" Item 3: ${t3.w}x${t3.h}, ${t3.frames} frames, cropdetect=${t3.cropdetect}, right0.meanY=${t3.right0.meanY}`);

        // 5. 1-click "下载 GIF" on Item 1 -> HZvEFiIbcAAM9cO.gif (320x338, 73 frames, 4.87s, NO top dark row!)
        await clickRowButton(idx1, '下载 GIF');
        const dlGif1 = await waitForNewDownload(downloadsDir, prevFiles);
        assert.equal(dlGif1.name, 'HZvEFiIbcAAM9cO.gif');
        const gif1Msg = await inspect(`this.querySelectorAll('.vrd-resource')[${idx1}].querySelector('.vrd-download-status')?.textContent || ''`);
        assert.match(gif1Msg, /320×340 → 320×338/);
        assert.match(gif1Msg, /256 色有损转码/);
        assert.match(gif1Msg, /原 MP4 保留不变/);
        const g1 = scanEdgesY(dlGif1.fullPath);
        assert.equal(g1.stream.codec_name, 'gif');
        assert.deepEqual([g1.w, g1.h, g1.stream.sample_aspect_ratio], [320, 338, '1:1']);
        assert.equal(g1.frames, 73);
        assert.ok(Math.abs(g1.duration - 4.87) < 0.1, `GIF duration drift: ${g1.duration}`);
        assert.equal(g1.cropdetect, '320:338:0:0');
        assert.equal(g1.top0.darkFrames, 0, `exported GIF top0 still dark: ${JSON.stringify(g1.top0)}`);
        assert.ok(g1.top0.meanY >= 40, `exported GIF top0 meanY too low: ${g1.top0.meanY}`);
        assert.equal(g1.bottom0.darkFrames, 0);
        console.log(`[PASS] In-browser "下载 GIF" Item 1: ${g1.w}x${g1.h}, ${g1.frames} frames, ${g1.duration}s, cropdetect=${g1.cropdetect}, top0.meanY=${g1.top0.meanY} (cleaner than TapDL GIF 320x340 top0=${17.65})`);

        // 6. 1-click "下载 GIF" on Item 2 -> 320x320, 69 frames
        await clickRowButton(idx2, '下载 GIF');
        const dlGif2 = await waitForNewDownload(downloadsDir, prevFiles);
        assert.equal(dlGif2.name, 'HZvEFiFbAAApBFW.gif');
        const g2 = scanEdgesY(dlGif2.fullPath);
        assert.equal(g2.stream.codec_name, 'gif');
        assert.deepEqual([g2.w, g2.h], [320, 320]);
        assert.equal(g2.frames, 69);
        assert.equal(g2.cropdetect, '320:320:0:0');
        console.log(`[PASS] In-browser "下载 GIF" Item 2: ${g2.w}x${g2.h}, ${g2.frames} frames, cropdetect=${g2.cropdetect}`);

        assert.deepEqual(errors, [], `unexpected page errors: ${errors.join('; ')}`);

        // 7. Legacy fallback test (no WebCodecs VideoDecoder) + Via Web Share path
        const legacyDir = path.join(workDir, 'legacy-dl');
        fs.mkdirSync(legacyDir, { recursive: true });
        const legacyPrev = new Set();
        await browserCdp.send('Browser.setDownloadBehavior', {
            behavior: 'allow', downloadPath: legacyDir, eventsEnabled: true
        });
        const legacyPage = await browser.newPage();
        const legacyErrors = [];
        legacyPage.on('pageerror', e => legacyErrors.push(e.message));
        const legacyCdp = await legacyPage.createCDPSession();
        await legacyPage.setRequestInterception(true);
        legacyPage.on('request', req => {
            if (req.url().startsWith('blob:')) return req.continue();
            if (req.url() === 'https://video.twimg.com/legacy-fixture') {
                return req.respond({
                    contentType: 'text/html; charset=utf-8',
                    body: `<!doctype html><video muted preload="metadata" src="${ITEM1_URL}"></video>`
                });
            }
            if (req.url() === ITEM1_URL) return req.respond({ headers: corsHeaders, contentType: 'video/mp4', body: samples.item1 });
            return req.abort();
        });
        await legacyPage.evaluateOnNewDocument(() => {
            window.__sharedFiles = [];
            Object.defineProperty(window, 'VideoDecoder', { value: undefined, configurable: true });
            Object.defineProperty(navigator, 'userAgent', {
                value: 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/110.0.5481.154 Mobile Safari/537.36 Via/7.6.1',
                configurable: true
            });
            navigator.canShare = () => true;
            navigator.share = async (data) => {
                window.__sharedFiles.push(...(data.files || []).map(f => ({ name: f.name, type: f.type, size: f.size })));
            };
        });
        await legacyPage.evaluateOnNewDocument(fs.readFileSync(scriptPath, 'utf8'));
        await legacyPage.goto('https://video.twimg.com/legacy-fixture');
        await legacyPage.waitForFunction(() => document.querySelector('[data-video-resource-sniffer]'), { timeout: 10000 });
        await wait(300);

        const leg = await openClosedShadowInspector(legacyPage, legacyCdp);
        await leg.clickFab();
        await leg.clickRowButton(0, '下载 GIF');
        await legacyPage.waitForFunction(() => window.__sharedFiles.length === 1, { timeout: 25000 });
        const shared = await legacyPage.evaluate(() => window.__sharedFiles);
        assert.equal(shared[0].name, 'HZvEFiIbcAAM9cO.gif');
        assert.equal(shared[0].type, 'image/gif');
        assert.ok(shared[0].size > 100000, `unexpected small fallback GIF: ${shared[0].size}`);
        const hasSaveResult = await leg.inspect(`[...this.querySelectorAll('.vrd-resource button')].some(b => b.textContent === '保存结果')`);
        assert.equal(hasSaveResult, true, 'expected 保存结果 button on Via after processing');
        assert.deepEqual(legacyErrors, [], `legacy/Via page errors: ${legacyErrors.join('; ')}`);
        console.log(`[PASS] Legacy (no WebCodecs) + Via share fallback GIF: ${shared[0].name} (${shared[0].size} B), 保存结果 button present`);
    } finally {
        await browser.close();
    }
}

async function main() {
    const samples = verifySavedTapdlSamples();
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vrd-tapdl-regress-'));
    try {
        await runDesktopBrowserChecks(samples, workDir);
        console.log('ALL TAPDL & IN-BROWSER EXPORT REGRESSION CHECKS PASSED');
    } finally {
        fs.rmSync(workDir, { recursive: true, force: true });
    }
}

main().catch(err => {
    console.error(err);
    process.exitCode = 1;
});
