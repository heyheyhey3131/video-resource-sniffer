// Real-Edge UI end-to-end regression for X GIF "去黑边 MP4" across normal,
// non-1:1 SAR (pasp-only, full FFmpeg SAR 2:1, and pure H.264 VUI-only SAR 2:1),
// and rotation matrix samples. Drives the actual closed-Shadow-DOM UI buttons
// and verifies real downloaded MP4 outputs (crop, pixels, pasp, tkhd, displaymatrix).
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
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
const { load } = require('./harness.cjs');
const repoRoot = path.resolve(__dirname, '..');
const scriptPath = path.join(repoRoot, '视频资源嗅探下载.user.js');
const sourcePath = path.join(__dirname, '.local', 'x128', 'HZvEFiIbcAAM9cO.mp4');
const source = fs.readFileSync(sourcePath);
const rotation = [0, 0x00010000, 0, 0xffff0000, 0, 0, 0, 0, 0x40000000];

function patchMetadata(buf, { sar = null, rotate = false, stripPasp = false, tkhdDims = null } = {}) {
    const bytes = Buffer.from(buf);
    if (sar) {
        const pasp = bytes.indexOf('pasp');
        assert.ok(pasp >= 0, 'source must contain pasp');
        bytes.writeUInt32BE(sar[0], pasp + 4);
        bytes.writeUInt32BE(sar[1], pasp + 8);
    }
    if (stripPasp) {
        const pasp = bytes.indexOf('pasp');
        if (pasp >= 0) bytes.write('free', pasp, 4, 'ascii');
    }
    if (rotate || tkhdDims) {
        const tkhd = bytes.indexOf('tkhd');
        assert.ok(tkhd >= 0, 'source must contain tkhd');
        const version = bytes[tkhd + 4];
        const matrixOffset = tkhd + 4 + (version === 1 ? 52 : 40);
        if (rotate) {
            for (let i = 0; i < rotation.length; i++) bytes.writeUInt32BE(rotation[i] >>> 0, matrixOffset + i * 4);
        }
        if (tkhdDims) {
            const dimOffset = matrixOffset + 36;
            bytes.writeUInt32BE((tkhdDims[0] * 65536) >>> 0, dimOffset);
            bytes.writeUInt32BE((tkhdDims[1] * 65536) >>> 0, dimOffset + 4);
        }
    }
    return bytes;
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

function probeVideo(file) {
    const data = JSON.parse(execFileSync('ffprobe', [
        '-v', 'error', '-select_streams', 'v:0', '-show_streams', '-of', 'json', file
    ], { encoding: 'utf8' }));
    return data.streams[0];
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
    async function clickFab() {
        const box = await inspect(`this.querySelector('.vrd-fab')?.getBoundingClientRect().toJSON()`);
        assert.ok(box?.width && box.height, 'FAB missing');
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        await wait(200);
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
    return { inspect, clickFab, clickRowButton };
}

async function waitForDownload(downloadsDir, prevFiles, inspect, rowIndex, timeoutMs = 25000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const files = fs.readdirSync(downloadsDir).filter(f => !f.endsWith('.crdownload') && !f.endsWith('.tmp'));
        const added = files.filter(f => !prevFiles.has(f));
        if (added.length > 0) {
            const fullPath = path.join(downloadsDir, added[0]);
            const s1 = fs.statSync(fullPath).size;
            await wait(150);
            const s2 = fs.statSync(fullPath).size;
            if (s1 > 0 && s1 === s2) {
                prevFiles.add(added[0]);
                const status = await inspect(`this.querySelectorAll('.vrd-resource')[${rowIndex}].querySelector('.vrd-download-status')?.textContent || ''`);
                return { name: added[0], fullPath, status };
            }
        }
        const status = await inspect(`this.querySelectorAll('.vrd-resource')[${rowIndex}].querySelector('.vrd-download-status')?.textContent || ''`);
        if (status.includes('失败')) {
            throw new Error(`UI export failed on row ${rowIndex}: ${status}`);
        }
        await wait(100);
    }
    throw new Error(`Timed out waiting for download on row ${rowIndex}`);
}

async function main() {
    const api = load();
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vrd-metadata-regression-'));
    const downloadsDir = path.join(temp, 'downloads');
    fs.mkdirSync(downloadsDir, { recursive: true });
    const prevFiles = new Set();

    // Build real FFmpeg SAR 2:1 sample + pure H.264 VUI-only SAR 2:1 (no pasp, tkhd 320x340)
    const ffmpegSarPath = path.join(temp, 'ffmpeg-sar2x1-src.mp4');
    execFileSync('ffmpeg', [
        '-y', '-v', 'error', '-i', sourcePath,
        '-vf', 'setsar=2/1',
        '-c:v', 'libx264', '-crf', '18', '-pix_fmt', 'yuv420p',
        '-movflags', '+faststart', ffmpegSarPath
    ]);
    const ffmpegSarBytes = fs.readFileSync(ffmpegSarPath);
    const pureVuiSarBytes = patchMetadata(ffmpegSarBytes, { stripPasp: true, tkhdDims: [320, 340] });
    // Confirm pure VUI sample truly has container SAR 1:1 before decoding
    assert.deepEqual([
        api.parseMp4Tracks(pureVuiSarBytes).tracks[0].sarWidth,
        api.parseMp4Tracks(pureVuiSarBytes).tracks[0].sarHeight
    ], [1, 1]);

    const cases = [
        {
            name: 'normal',
            file: 'normal-xgif.mp4',
            bytes: source,
            expectedSar: [1, 1],
            expectedTkhdWidth: 320,
            expectedMatrix: null
        },
        {
            name: 'pasp-sar-2x1',
            file: 'pasp-sar2x1.mp4',
            bytes: patchMetadata(source, { sar: [2, 1] }),
            expectedSar: [2, 1],
            expectedTkhdWidth: 640,
            expectedMatrix: null
        },
        {
            name: 'ffmpeg-sar-2x1',
            file: 'ffmpeg-sar2x1.mp4',
            bytes: ffmpegSarBytes,
            expectedSar: [2, 1],
            expectedTkhdWidth: 640,
            expectedMatrix: null
        },
        {
            name: 'vui-only-sar-2x1',
            file: 'vui-only-sar2x1.mp4',
            bytes: pureVuiSarBytes,
            expectedSar: [2, 1],
            expectedTkhdWidth: 640,
            expectedMatrix: null
        },
        {
            name: 'rotation',
            file: 'rotation90.mp4',
            bytes: patchMetadata(source, { rotate: true }),
            expectedSar: [1, 1],
            expectedTkhdWidth: 320,
            expectedMatrix: rotation
        }
    ];

    const browser = await puppeteer.launch({
        executablePath: process.env.BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
    });
    try {
        const browserCdp = await browser.target().createCDPSession();
        await browserCdp.send('Browser.setDownloadBehavior', {
            behavior: 'allow', downloadPath: downloadsDir, eventsEnabled: true
        });

        const page = await browser.newPage();
        const pageErrors = [];
        page.on('pageerror', err => pageErrors.push(err.message));
        const cdp = await page.createCDPSession();
        await page.setViewport({ width: 1024, height: 900 });
        await page.setRequestInterception(true);
        const byUrl = new Map(cases.map(c => [`https://video.twimg.com/tweet_video/${c.file}`, c]));
        page.on('request', req => {
            const url = req.url();
            if (url.startsWith('blob:')) return req.continue();
            if (url === 'https://video.twimg.com/metadata-ui-fixture') {
                return req.respond({
                    contentType: 'text/html; charset=utf-8',
                    body: '<!doctype html><title>X GIF Metadata UI Fixture</title>'
                        + [...byUrl.keys()].map(u => `<video muted preload="metadata" src="${u}"></video>`).join('')
                });
            }
            const item = byUrl.get(url);
            if (item) {
                return req.respond({
                    headers: { 'Access-Control-Allow-Origin': '*' },
                    contentType: 'video/mp4',
                    body: item.bytes
                });
            }
            return req.abort();
        });

        await page.evaluateOnNewDocument(fs.readFileSync(scriptPath, 'utf8'));
        await page.goto('https://video.twimg.com/metadata-ui-fixture');
        await page.waitForFunction(
            count => document.querySelectorAll('video').length === count && document.querySelector('[data-video-resource-sniffer]'),
            { timeout: 10000 },
            cases.length
        );
        await wait(350);

        const hostVersion = await page.evaluate(() => document.querySelector('[data-video-resource-sniffer]')?.dataset.version || '');
        assert.equal(hostVersion, api.SCRIPT_VERSION);

        const { inspect, clickFab, clickRowButton } = await openClosedShadowInspector(page, cdp);
        await clickFab();

        const footerText = await inspect(`this.querySelector('.vrd-footer')?.textContent || ''`);
        assert.ok(footerText.includes(`v${api.SCRIPT_VERSION}`), `footer missing version: ${footerText}`);

        const titles = await inspect(`[...this.querySelectorAll('.vrd-resource')].map(r => r.querySelector('.vrd-resource-title')?.textContent)`);
        assert.equal(titles.length, cases.length);

        for (const testCase of cases) {
            const rowIndex = titles.indexOf(testCase.file);
            assert.ok(rowIndex >= 0, `UI row missing for ${testCase.file}`);
            await clickRowButton(rowIndex, '去黑边 MP4');
            const dl = await waitForDownload(downloadsDir, prevFiles, inspect, rowIndex);
            assert.equal(dl.name, testCase.file.replace(/\.mp4$/, '-trimmed.mp4'));
            assert.match(dl.status, /已导出去黑边 MP4/);
            assert.match(dl.status, /320×340 → 320×338/);

            const output = fs.readFileSync(dl.fullPath);
            const track = api.parseMp4Tracks(output).tracks[0];
            assert.deepEqual([track.width, track.height], [320, 338]);
            assert.deepEqual([track.sarWidth, track.sarHeight], testCase.expectedSar);
            assert.equal(Math.round(track.tkhdWidth), testCase.expectedTkhdWidth);
            assert.equal(Math.round(track.tkhdHeight), 338);
            if (testCase.expectedMatrix) assert.deepEqual(Array.from(track.matrix), testCase.expectedMatrix);

            const stream = probeVideo(dl.fullPath);
            assert.deepEqual([
                stream.width,
                stream.height,
                stream.sample_aspect_ratio
            ], [320, 338, `${testCase.expectedSar[0]}:${testCase.expectedSar[1]}`]);
            if (testCase.expectedMatrix) {
                const dm = (stream.side_data_list || []).find(s => s.side_data_type === 'Display Matrix');
                assert.ok(dm && Math.abs(dm.rotation) === 90, `expected 90deg display matrix, got ${JSON.stringify(stream.side_data_list)}`);
            }
            const cropAfter = runCropdetect(dl.fullPath);
            assert.equal(cropAfter, testCase.expectedMatrix ? '338:320:0:0' : '320:338:0:0');
            console.log(`[PASS] UI ${testCase.name}: ${dl.name}, 320x338, SAR ${testCase.expectedSar.join(':')}, tkhd=${Math.round(track.tkhdWidth)}x${Math.round(track.tkhdHeight)}, cropdetect=${cropAfter}`);
        }

        // Verify duplicate legacy-instance warning in real Edge
        const dupPage = await browser.newPage();
        const dupWarnings = [];
        dupPage.on('console', msg => { if (msg.type() === 'warn' || msg.type() === 'warning') dupWarnings.push(msg.text()); });
        await dupPage.setRequestInterception(true);
        dupPage.on('request', req => {
            if (req.url() === 'https://page.test/') return req.respond({ contentType: 'text/html', body: '<body></body>' });
            return req.abort();
        });
        await dupPage.evaluateOnNewDocument(() => {
            Object.defineProperty(window, '__video_resource_sniffer_v1__', { value: true });
        });
        await dupPage.evaluateOnNewDocument(fs.readFileSync(scriptPath, 'utf8'));
        await dupPage.goto('https://page.test/');
        assert.ok(dupWarnings.some(w => w.includes('旧版本') && w.includes(`v${api.SCRIPT_VERSION}`)),
            `expected legacy duplicate warning, got: ${JSON.stringify(dupWarnings)}`);
        await dupPage.close();
        console.log(`[PASS] Legacy duplicate instance detected and warned in Edge`);

        assert.deepEqual(pageErrors, [], `unexpected page errors: ${pageErrors.join('; ')}`);
    } finally {
        await browser.close();
        fs.rmSync(temp, { recursive: true, force: true });
    }
    console.log('ALL METADATA EXPORT REGRESSION CHECKS PASSED');
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
