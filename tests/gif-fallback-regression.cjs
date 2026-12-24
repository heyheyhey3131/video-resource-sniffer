// Real-Edge UI regression for X post https://x.com/Miduowa/status/2135415634955825379?s=09
// (HaJmXIvbgAAAPtI.mp4, 512x512, 98 frames, 3.92s, H.264 Main with B-frames).
// Drives the actual closed Shadow DOM UI under mobile Via UA (Chrome/110 style) WITHOUT --disable-gpu
// to exercise the real hardware VideoDecoder buffer pool and verifies:
// 1. WebCodecs normal path (real GPU hardware decoder): "下载 GIF" completes without hanging at
//    "检测黑边中…", invokes Via navigator.share with valid 512x512 98-frame GIF89a, exposes "保存结果",
//    and keeps "去黑边 MP4" (untrimmed exact bytes) + original "下载" intact.
// 2. WebCodecs hang/stall auto-fallback: when VideoDecoder.flush() hangs forever (simulating Via/old
//    WebView stall), bounded timeout aborts WebCodecs, closes the decoder, and automatically falls back
//    to <video> seek + <canvas>, producing a valid animated 512x512 GIF89a via Via share / 保存结果.
// 3. WebCodecs error auto-fallback: when VideoDecoder reports EncodingError / copyTo fails, automatically
//    falls back to <video> seek + <canvas> and delivers a valid GIF89a.
// 4. Cancellation: clicking "取消处理" while stalled cancels immediately without falling back.
// 5. Via gesture-expiry & non-share save: NotAllowedError on automatic share prompts user and clicking
//    "保存结果" succeeds with fresh user gesture; without navigator.share, anchor download + "保存结果" work.
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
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
        try { return require(require.resolve('puppeteer-core', { paths: [dir] })); } catch (_) {}
    }
    return require('puppeteer-core');
}

const puppeteer = loadPuppeteer();
const repoRoot = path.resolve(__dirname, '..');
const scriptPath = path.join(repoRoot, '视频资源嗅探下载.user.js');
const localDir = path.join(__dirname, '.local', 'x1213');
const samplePath = path.join(localDir, 'HaJmXIvbgAAAPtI.mp4');
const sampleUrl = 'https://video.twimg.com/tweet_video/HaJmXIvbgAAAPtI.mp4';
const expectedBytes = 67855;
const expectedSha256 = '380621918131ee9cfe8e192403644662361fd18874f947ba33a595209abfd7c0';
const viaUa = 'Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/110.0.5481.154 Mobile Safari/537.36 Via/7.6.1';

const sha256 = buf => createHash('sha256').update(buf).digest('hex');

function ensureSample() {
    fs.mkdirSync(localDir, { recursive: true });
    if (fs.existsSync(samplePath)) {
        const existing = fs.readFileSync(samplePath);
        if (existing.length === expectedBytes && sha256(existing) === expectedSha256) return existing;
    }
    execFileSync('curl.exe', ['-q', '-fsSL', '--max-time', '30', sampleUrl, '-o', samplePath]);
    const downloaded = fs.readFileSync(samplePath);
    assert.equal(downloaded.length, expectedBytes, 'HaJmXIvbgAAAPtI.mp4 byte length mismatch');
    assert.equal(sha256(downloaded), expectedSha256, 'HaJmXIvbgAAAPtI.mp4 SHA-256 mismatch');
    return downloaded;
}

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

async function openClosedShadowInspector(page, cdp) {
    const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
    const findHost = node => {
        if (node.attributes?.includes('data-video-resource-sniffer')) return node;
        for (const c of node.children || []) {
            const found = findHost(c);
            if (found) return found;
        }
        return null;
    };
    const host = findHost(root);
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

    async function clickFab() {
        const box = await inspect(`this.querySelector('.vrd-fab')?.getBoundingClientRect().toJSON()`);
        assert.ok(box?.width && box.height, 'FAB missing');
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        await wait(250);
    }

    async function clickRowButton(buttonText) {
        const box = await inspect(`(() => {
            const row = this.querySelector('.vrd-resource');
            const btn = row && [...row.querySelectorAll('button')].find(b => b.textContent === ${JSON.stringify(buttonText)});
            if (btn) btn.scrollIntoView({ block: 'center' });
            return btn ? btn.getBoundingClientRect().toJSON() : null;
        })()`);
        assert.ok(box?.width && box.height, `button "${buttonText}" missing`);
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    }

    async function getRowState() {
        return inspect(`(() => {
            const row = this.querySelector('.vrd-resource');
            return {
                title: row?.querySelector('.vrd-resource-title')?.textContent || '',
                buttons: row ? [...row.querySelectorAll('button')].map(b => b.textContent) : [],
                status: row?.querySelector('.vrd-download-status')?.textContent || '',
                toast: this.querySelector('.vrd-toast')?.textContent || ''
            };
        })()`);
    }

    return { inspect, clickFab, clickRowButton, getRowState };
}

async function setupViaPage(browser, mp4Bytes, initHook) {
    const page = await browser.newPage();
    const pageErrors = [];
    page.on('pageerror', e => pageErrors.push(e.message));
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2.75, isMobile: true, hasTouch: true });
    await page.setUserAgent(viaUa);
    await page.setRequestInterception(true);
    page.on('request', req => {
        const url = req.url();
        if (url.startsWith('blob:')) return req.continue();
        if (url === 'https://x.com/Miduowa/status/2135415634955825379') {
            return req.respond({
                contentType: 'text/html; charset=utf-8',
                body: `<!doctype html><title>X GIF Post 2135415634955825379</title>
<video muted playsinline preload="metadata" src="${sampleUrl}"></video>`
            });
        }
        if (url === sampleUrl) {
            return req.respond({
                headers: { 'Access-Control-Allow-Origin': '*' },
                contentType: 'video/mp4',
                body: mp4Bytes
            });
        }
        return req.abort();
    });
    if (initHook) await page.evaluateOnNewDocument(initHook);
    await page.evaluateOnNewDocument(fs.readFileSync(scriptPath, 'utf8'));
    await page.goto('https://x.com/Miduowa/status/2135415634955825379');
    await page.waitForFunction(
        () => document.querySelector('video')?.videoWidth === 512 && document.querySelector('[data-video-resource-sniffer]'),
        { timeout: 10000 }
    );
    await wait(250);
    const cdp = await page.createCDPSession();
    const ui = await openClosedShadowInspector(page, cdp);
    await ui.clickFab();
    return { page, cdp, ui, pageErrors };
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

async function main() {
    const mp4Bytes = ensureSample();
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vrd-gif-fallback-'));
    const downloadsDir = path.join(workDir, 'downloads');
    fs.mkdirSync(downloadsDir, { recursive: true });
    const prevFiles = new Set();

    // Launch real Edge WITH GPU enabled (NO --disable-gpu) to exercise the real hardware VideoDecoder pool!
    const browser = await puppeteer.launch({
        executablePath: process.env.BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
        headless: true,
        timeout: 25000,
        args: ['--no-sandbox']
    });

    try {
        const browserCdp = await browser.target().createCDPSession();
        await browserCdp.send('Browser.setDownloadBehavior', {
            behavior: 'allow', downloadPath: downloadsDir, eventsEnabled: true
        });

        // 1. WebCodecs NORMAL path on real GPU hardware decoder + Via navigator.share + 去黑边 MP4 (untrimmed)
        {
            const { page, ui, pageErrors } = await setupViaPage(browser, mp4Bytes, () => {
                window.__shared = [];
                window.__vdStats = { constructed: 0, outputs: 0, closed: 0 };
                const OrigVD = window.VideoDecoder;
                class TrackedVD extends OrigVD {
                    constructor(init) {
                        window.__vdStats.constructed++;
                        super({
                            output: f => { window.__vdStats.outputs++; init.output(f); },
                            error: e => init.error(e)
                        });
                    }
                    close() { window.__vdStats.closed++; return super.close(); }
                }
                TrackedVD.isConfigSupported = OrigVD.isConfigSupported.bind(OrigVD);
                window.VideoDecoder = TrackedVD;

                navigator.canShare = () => true;
                navigator.share = async (data) => {
                    const files = [];
                    for (const f of data.files || []) {
                        const bytes = Array.from(new Uint8Array(await f.arrayBuffer()));
                        files.push({ name: f.name, type: f.type, size: f.size, bytes });
                    }
                    window.__shared.push(files);
                };
            });

            const t0 = Date.now();
            await ui.clickRowButton('下载 GIF');
            await page.waitForFunction(() => window.__shared.length === 1, { timeout: 15000 });
            const elapsedMs = Date.now() - t0;

            const state = await ui.getRowState();
            assert.equal(state.title, 'HaJmXIvbgAAAPtI.mp4');
            assert.ok(state.buttons.includes('保存结果'), 'expected 保存结果 button after GIF export');
            assert.match(state.status, /已导出 GIF：HaJmXIvbgAAAPtI\.gif/);
            assert.match(state.status, /512×512（未检出固定黑边）/);
            assert.match(state.status, /98 帧/);

            const vdStats = await page.evaluate(() => window.__vdStats);
            assert.equal(vdStats.constructed, 2, 'expected 2 WebCodecs passes (detect + encode)');
            assert.equal(vdStats.outputs, 196, 'expected 98*2 decoded frames from WebCodecs');
            assert.equal(vdStats.closed, 2, 'expected all VideoDecoders closed');

            const sharedFile = await page.evaluate(() => window.__shared[0][0]);
            assert.equal(sharedFile.name, 'HaJmXIvbgAAAPtI.gif');
            assert.equal(sharedFile.type, 'image/gif');
            const gifOut = path.join(workDir, 'normal-webcodecs.gif');
            fs.writeFileSync(gifOut, Buffer.from(sharedFile.bytes));
            const probe = probeMedia(gifOut);
            const s = probe.streams[0];
            assert.equal(s.codec_name, 'gif');
            assert.deepEqual([s.width, s.height], [512, 512]);
            assert.equal(Number(s.nb_frames), 98);
            assert.ok(Math.abs(Number(probe.format.duration) - 3.92) < 0.15, `GIF duration drift: ${probe.format.duration}`);
            assert.equal(runCropdetect(gifOut), '512:512:0:0');

            // Also test "去黑边 MP4" on HaJmXIvbgAAAPtI.mp4 (no black borders -> exact original bytes)
            await ui.clickRowButton('去黑边 MP4');
            await page.waitForFunction(() => window.__shared.length === 2, { timeout: 15000 });
            const trimmedMp4File = await page.evaluate(() => window.__shared[1][0]);
            assert.equal(trimmedMp4File.name, 'HaJmXIvbgAAAPtI-untrimmed.mp4');
            assert.equal(trimmedMp4File.type, 'video/mp4');
            assert.equal(sha256(Buffer.from(trimmedMp4File.bytes)), expectedSha256);

            assert.deepEqual(pageErrors, []);
            console.log(`[PASS] 1. WebCodecs normal (real GPU, Via UA): HaJmXIvbgAAAPtI.gif 512x512 98f ${probe.format.duration}s in ${elapsedMs}ms, untrimmed MP4 intact`);
            await page.close();
        }

        // 2. WebCodecs HUNG flush() -> bounded timeout + automatic fallback to <video> seek + <canvas> + Via share
        {
            const { page, ui, pageErrors } = await setupViaPage(browser, mp4Bytes, () => {
                window.__shared = [];
                window.__hungStats = { flushCalled: 0, closed: 0 };
                class HungFlushVideoDecoder {
                    constructor(init) { this._init = init; this.state = 'unconfigured'; this.decodeQueueSize = 0; }
                    static async isConfigSupported() { return { supported: true }; }
                    configure() { this.state = 'configured'; }
                    decode() { /* simulate decoder that accepts chunks but never outputs */ }
                    flush() { window.__hungStats.flushCalled++; return new Promise(() => {}); }
                    close() { this.state = 'closed'; window.__hungStats.closed++; }
                }
                window.VideoDecoder = HungFlushVideoDecoder;
                navigator.canShare = () => true;
                navigator.share = async (data) => {
                    const files = [];
                    for (const f of data.files || []) {
                        const bytes = Array.from(new Uint8Array(await f.arrayBuffer()));
                        files.push({ name: f.name, type: f.type, size: f.size, bytes });
                    }
                    window.__shared.push(files);
                };
            });

            const t0 = Date.now();
            await ui.clickRowButton('下载 GIF');
            await page.waitForFunction(() => window.__shared.length === 1, { timeout: 25000 });
            const elapsedMs = Date.now() - t0;

            const hungStats = await page.evaluate(() => window.__hungStats);
            assert.equal(hungStats.flushCalled, 1, 'expected WebCodecs flush to be attempted once before timeout fallback');
            assert.equal(hungStats.closed, 1, 'expected hung VideoDecoder to be closed on timeout');

            const state = await ui.getRowState();
            assert.ok(state.buttons.includes('保存结果'), 'expected 保存结果 button after fallback GIF');
            assert.match(state.status, /已导出 GIF：HaJmXIvbgAAAPtI\.gif/);
            assert.match(state.status, /512×512/);

            const sharedFile = await page.evaluate(() => window.__shared[0][0]);
            assert.equal(sharedFile.name, 'HaJmXIvbgAAAPtI.gif');
            assert.equal(sharedFile.type, 'image/gif');
            const gifOut = path.join(workDir, 'hung-fallback.gif');
            fs.writeFileSync(gifOut, Buffer.from(sharedFile.bytes));
            const probe = probeMedia(gifOut);
            const s = probe.streams[0];
            assert.equal(s.codec_name, 'gif');
            assert.deepEqual([s.width, s.height], [512, 512]);
            assert.ok(Number(s.nb_frames) >= 40, `expected animated fallback GIF frames, got ${s.nb_frames}`);
            assert.ok(Math.abs(Number(probe.format.duration) - 3.92) < 0.25, `fallback GIF duration drift: ${probe.format.duration}`);

            assert.deepEqual(pageErrors, []);
            console.log(`[PASS] 2. WebCodecs hung flush() -> auto fallback (<video>+<canvas>): ${s.width}x${s.height} ${s.nb_frames}f ${probe.format.duration}s in ${elapsedMs}ms`);
            await page.close();
        }

        // 3. WebCodecs ERROR (EncodingError) -> fast auto-fallback to <video> seek + <canvas>
        {
            const { page, ui, pageErrors } = await setupViaPage(browser, mp4Bytes, () => {
                window.__shared = [];
                window.__errStats = { attempts: 0 };
                class FailingVideoDecoder {
                    constructor(init) { this._init = init; this.state = 'unconfigured'; this.decodeQueueSize = 0; }
                    static async isConfigSupported() { return { supported: true }; }
                    configure() {
                        window.__errStats.attempts++;
                        this.state = 'configured';
                    }
                    decode() {
                        this.state = 'closed';
                        setTimeout(() => this._init.error(new DOMException('MediaCodec decoder error', 'EncodingError')), 0);
                    }
                    flush() { return Promise.reject(new DOMException('Decoder closed', 'InvalidStateError')); }
                    close() { this.state = 'closed'; }
                }
                window.VideoDecoder = FailingVideoDecoder;
                navigator.canShare = () => true;
                navigator.share = async (data) => {
                    window.__shared.push((data.files || []).map(f => ({ name: f.name, type: f.type, size: f.size })));
                };
            });

            const t0 = Date.now();
            await ui.clickRowButton('下载 GIF');
            await page.waitForFunction(() => window.__shared.length === 1, { timeout: 20000 });
            const elapsedMs = Date.now() - t0;

            const errStats = await page.evaluate(() => window.__errStats);
            assert.ok(errStats.attempts >= 1, 'expected WebCodecs attempt before fallback');
            const shared = await page.evaluate(() => window.__shared[0][0]);
            assert.equal(shared.name, 'HaJmXIvbgAAAPtI.gif');
            assert.equal(shared.type, 'image/gif');
            assert.ok(shared.size > 100000, `unexpected small fallback GIF: ${shared.size}`);
            assert.deepEqual(pageErrors, []);
            console.log(`[PASS] 3. WebCodecs EncodingError -> fast auto fallback (<video>+<canvas>): ${shared.size} B in ${elapsedMs}ms`);
            await page.close();
        }

        // 4. User clicks "取消处理" while stalled -> immediate cancel, NO fallback, NO share
        {
            const { page, ui, pageErrors } = await setupViaPage(browser, mp4Bytes, () => {
                window.__shared = [];
                class HungVideoDecoder {
                    constructor(init) { this._init = init; this.state = 'unconfigured'; this.decodeQueueSize = 0; }
                    static async isConfigSupported() { return { supported: true }; }
                    configure() { this.state = 'configured'; }
                    decode() {}
                    flush() { return new Promise(() => {}); }
                    close() { this.state = 'closed'; }
                }
                window.VideoDecoder = HungVideoDecoder;
                navigator.canShare = () => true;
                navigator.share = async () => { window.__shared.push('unexpected'); };
            });

            await ui.clickRowButton('下载 GIF');
            await wait(300);
            const busyState = await ui.getRowState();
            assert.ok(busyState.buttons.includes('检测黑边中…'), `expected 检测黑边中…, got ${JSON.stringify(busyState.buttons)}`);
            assert.ok(busyState.buttons.includes('取消处理'), 'expected 取消处理 button');

            const tCancel = Date.now();
            await ui.clickRowButton('取消处理');
            await page.waitForFunction(() => true);
            for (let i = 0; i < 30; i++) {
                await wait(50);
                const s = await ui.getRowState();
                if (s.buttons.includes('下载 GIF')) break;
            }
            const cancelMs = Date.now() - tCancel;
            const afterCancel = await ui.getRowState();
            assert.ok(afterCancel.buttons.includes('下载 GIF'), 'expected 下载 GIF restored after cancel');
            assert.match(afterCancel.status, /已取消浏览器内导出/);
            assert.ok(cancelMs < 1500, `cancel took too long: ${cancelMs}ms`);
            assert.equal(await page.evaluate(() => window.__shared.length), 0);
            assert.deepEqual(pageErrors, []);
            console.log(`[PASS] 4. Immediate cancel via "取消处理" in ${cancelMs}ms (no fallback, no share)`);
            await page.close();
        }

        // 5. Via gesture expiry (NotAllowedError on automatic share) -> click "保存结果" triggers share;
        //    AND without navigator.share, anchor download saves HaJmXIvbgAAAPtI.gif + exposes "保存结果"
        {
            const { page, ui, pageErrors } = await setupViaPage(browser, mp4Bytes, () => {
                window.__shareAttempts = 0;
                window.__shared = [];
                navigator.canShare = () => true;
                navigator.share = async (data) => {
                    window.__shareAttempts++;
                    if (window.__shareAttempts === 1) {
                        throw new DOMException('Must be handling a user gesture', 'NotAllowedError');
                    }
                    window.__shared.push((data.files || []).map(f => ({ name: f.name, type: f.type, size: f.size })));
                };
            });

            await ui.clickRowButton('下载 GIF');
            for (let i = 0; i < 80; i++) {
                await wait(150);
                const s = await ui.getRowState();
                if (s.buttons.includes('保存结果')) break;
            }
            const afterAuto = await ui.getRowState();
            assert.ok(afterAuto.buttons.includes('保存结果'), 'expected 保存结果 button when automatic share got NotAllowedError');
            assert.match(afterAuto.status, /请点击「保存结果」/);
            assert.equal(await page.evaluate(() => window.__shareAttempts), 1);

            await ui.clickRowButton('保存结果');
            await page.waitForFunction(() => window.__shared.length === 1, { timeout: 5000 });
            const manualShared = await page.evaluate(() => window.__shared[0][0]);
            assert.equal(manualShared.name, 'HaJmXIvbgAAAPtI.gif');
            assert.equal(manualShared.type, 'image/gif');
            assert.deepEqual(pageErrors, []);
            console.log(`[PASS] 5a. Via NotAllowedError handled gracefully; clicking "保存结果" succeeded (${manualShared.size} B)`);
            await page.close();

            // 5b. Via without navigator.share -> anchor download fallback + "保存结果"
            const noShare = await setupViaPage(browser, mp4Bytes, () => {
                Object.defineProperty(navigator, 'share', { value: undefined, configurable: true });
            });
            await noShare.ui.clickRowButton('下载 GIF');
            const dl = await waitForNewDownload(downloadsDir, prevFiles);
            assert.equal(dl.name, 'HaJmXIvbgAAAPtI.gif');
            const dlProbe = probeMedia(dl.fullPath);
            assert.equal(dlProbe.streams[0].codec_name, 'gif');
            assert.deepEqual([dlProbe.streams[0].width, dlProbe.streams[0].height], [512, 512]);
            const noShareState = await noShare.ui.getRowState();
            assert.ok(noShareState.buttons.includes('保存结果'));
            assert.deepEqual(noShare.pageErrors, []);
            console.log(`[PASS] 5b. Via without navigator.share fell back to anchor download (${dl.name}) + "保存结果"`);
            await noShare.page.close();
        }

        console.log('ALL HAJMXIVBGAAAPTI GIF FALLBACK REGRESSION CHECKS PASSED');
    } finally {
        await browser.close();
        fs.rmSync(workDir, { recursive: true, force: true });
    }
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
