// End-to-end regression test for v1.2.8 optional local auto-trim ("自动去黑边"):
// 1. Verifies the closed-Shadow-DOM dialog, PowerShell and bash/Termux clipboard commands,
//    no URL/Referer/token leakage, and hiding on protected/unsaved HLS resources.
// 2. Runs real FFmpeg cropdetect=limit=24:round=2:reset=0 on the target X post's first video
//    (HZvEFiIbcAAM9cO.mp4, 320x340), executes the copied PowerShell command (and bash if present),
//    and verifies output dimensions, frame count, duration, non-overwrite (-n), intact source,
//    and pixel-level removal of the top 2 dark rows.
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
        try {
            return require(require.resolve('puppeteer-core', { paths: [dir] }));
        } catch (_) {}
    }
    return require('puppeteer-core');
}

const puppeteer = loadPuppeteer();
const repoRoot = path.resolve(__dirname, '..');
const scriptPath = path.join(repoRoot, '视频资源嗅探下载.user.js');
const localDir = path.join(__dirname, '.local', 'x128');
const samplePath = path.join(localDir, 'HZvEFiIbcAAM9cO.mp4');
const sampleUrl = 'https://video.twimg.com/tweet_video/HZvEFiIbcAAM9cO.mp4';
const expectedSha256 = 'dce3bfd4c9457bbe02b1d31efc53cd57385f15e634d285a4e9d9daae7bbfcac5';
const expectedBytes = 111979;

const sha256 = buf => createHash('sha256').update(buf).digest('hex');

function ensureSample() {
    fs.mkdirSync(localDir, { recursive: true });
    if (fs.existsSync(samplePath)) {
        const existing = fs.readFileSync(samplePath);
        if (existing.length === expectedBytes && sha256(existing) === expectedSha256) return samplePath;
    }
    execFileSync('curl.exe', ['-q', '-fsSL', '--max-time', '30', sampleUrl, '-o', samplePath]);
    const downloaded = fs.readFileSync(samplePath);
    assert.equal(downloaded.length, expectedBytes, 'sample byte length mismatch');
    assert.equal(sha256(downloaded), expectedSha256, 'sample SHA-256 mismatch');
    return samplePath;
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
    assert.equal(res.status, 0, `cropdetect failed: ${res.stderr}`);
    const matches = [...res.stderr.matchAll(/crop=(\d+:\d+:\d+:\d+)/g)].map(m => m[1]);
    assert.ok(matches.length > 0, 'cropdetect produced no crop values');
    return { last: matches[matches.length - 1], count: matches.length };
}

function scanEdgeRows(file) {
    const { streams } = probeMedia(file);
    const { width: w, height: h } = streams[0];
    const y = execFileSync('ffmpeg', [
        '-v', 'error', '-i', file, '-vf', 'extractplanes=y',
        '-fps_mode', 'passthrough', '-f', 'rawvideo', '-'
    ], { maxBuffer: 64 << 20 });
    const frames = y.length / (w * h);
    assert.equal(Number.isInteger(frames), true);
    const scanRow = r => {
        let sum = 0;
        let darkFrames24 = 0;
        let meanLe20Frames = 0;
        for (let f = 0; f < frames; f++) {
            const base = (f * h + r) * w;
            let rowSum = 0;
            let le24 = 0;
            for (let x = 0; x < w; x++) {
                const v = y[base + x];
                rowSum += v;
                if (v <= 24) le24++;
            }
            sum += rowSum;
            if (le24 >= w * 0.98) darkFrames24++;
            if (rowSum / w <= 20) meanLe20Frames++;
        }
        return {
            row: r,
            meanY: Number((sum / (frames * w)).toFixed(2)),
            darkFrames24,
            meanLe20Frames
        };
    };
    return {
        w,
        h,
        frames,
        top0: scanRow(0),
        top1: scanRow(1),
        top2: scanRow(2),
        bottom0: scanRow(h - 1)
    };
}

async function testBrowserCopy(mp4Bytes) {
    const browser = await puppeteer.launch({
        executablePath: process.env.BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
        headless: true,
        timeout: 20000,
        args: ['--no-sandbox', '--disable-gpu']
    });
    try {
        const page = await browser.newPage();
        console.log('Browser:', await browser.version());
        const cdp = await page.createCDPSession();
        const origin = 'https://trim.test';
        await cdp.send('Browser.grantPermissions', {
            origin,
            permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite']
        });
        const errors = [];
        page.on('pageerror', e => errors.push(e.message));
        page.on('dialog', async d => { errors.push(`unexpected dialog: ${d.type()}`); await d.dismiss(); });
        await page.setViewport({ width: 960, height: 800 });
        await page.setRequestInterception(true);
        page.on('request', req => {
            const u = new URL(req.url());
            if (u.origin === origin && u.pathname === '/status') {
                return req.respond({
                    contentType: 'text/html; charset=utf-8',
                    body: `<!doctype html><title>Trim test</title>
<video muted preload="metadata" src="/HZvEFiIbcAAM9cO.mp4?token=SECRET_MEDIA_TOKEN&amp;sig=FAKE_SIG"></video>
<a href="/unsaved.m3u8">hls</a>`
                });
            }
            if (u.origin === origin && u.pathname === '/HZvEFiIbcAAM9cO.mp4') {
                return req.respond({ contentType: 'video/mp4', body: mp4Bytes });
            }
            if (u.origin === origin && u.pathname === '/unsaved.m3u8') {
                return req.respond({
                    contentType: 'application/vnd.apple.mpegurl',
                    body: '#EXTM3U\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXTINF:2,\nseg.ts\n#EXT-X-ENDLIST'
                });
            }
            return req.abort();
        });

        await page.evaluateOnNewDocument(fs.readFileSync(scriptPath, 'utf8'));
        await page.goto(`${origin}/status?private=SECRET_PAGE_TOKEN`);
        await page.waitForFunction(
            () => document.querySelector('video')?.videoWidth === 320 && document.querySelector('[data-video-resource-sniffer]'),
            { timeout: 10000 }
        );

        const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
        const htmlNode = root.children.find(n => n.nodeName === 'HTML');
        const bodyNode = htmlNode.children.find(n => n.nodeName === 'BODY');
        const host = (bodyNode || htmlNode).children.find(n => n.attributes?.includes('data-video-resource-sniffer'));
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

        async function click(selector, text = '', index = 0) {
            const node = `[...this.querySelectorAll('${selector}')].filter(e => !('${text}') || e.textContent === '${text}')[${index}]`;
            const box = await inspect(`${node}?.getBoundingClientRect().toJSON()`);
            assert.ok(box?.width && box.height, `${selector} ${text} missing`);
            await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
            await wait(120);
        }

        await wait(250);
        await click('.vrd-fab');
        await wait(200);

        // Only the MP4 item should expose 自动去黑边; unsaved HLS must not
        const trimButtons = await inspect(`[...this.querySelectorAll('.vrd-resource button')].filter(b => b.textContent === '自动去黑边').length`);
        assert.equal(trimButtons, 1, 'expected exactly one 自动去黑边 button (MP4 only, not unsaved HLS)');

        // Open dialog, verify text and cancel / Escape / backdrop dismissal
        await click('.vrd-resource button', '自动去黑边');
        const dialogText = await inspect(`this.querySelector('.vrd-trim:modal')?.innerText || ''`);
        assert.match(dialogText, /HZvEFiIbcAAM9cO\.mp4/);
        assert.match(dialogText, /HZvEFiIbcAAM9cO-trimmed\.mp4/);
        assert.match(dialogText, /cropdetect=limit=24:round=2:reset=0/);
        assert.match(dialogText, /重编码/);
        assert.match(dialogText, /暗场景/);
        assert.match(dialogText, /不覆盖原件/);
        await click('.vrd-trim button', '取消');
        assert.equal(await inspect(`this.querySelector('.vrd-trim') === null`), true);

        await click('.vrd-resource button', '自动去黑边');
        await page.keyboard.press('Escape');
        await wait(120);
        assert.equal(await inspect(`this.querySelector('.vrd-trim') === null`), true);

        await click('.vrd-resource button', '自动去黑边');
        await page.mouse.click(10, 10);
        await wait(150);
        assert.equal(await inspect(`this.querySelector('.vrd-trim') === null`), true);

        // Copy PowerShell command
        await click('.vrd-resource button', '自动去黑边');
        await click('.vrd-trim button', '复制 PowerShell 命令');
        assert.equal(await inspect(`this.querySelector('.vrd-trim') === null`), true);
        const psCmd = await page.evaluate(() => navigator.clipboard.readText());
        assert.match(psCmd, /cropdetect=limit=24:round=2:reset=0/);
        assert.match(psCmd, /crop=/);
        assert.match(psCmd, / -n -i /);
        assert.match(psCmd, /libx264/);
        assert.match(psCmd, /HZvEFiIbcAAM9cO-trimmed\.mp4/);
        assert.doesNotMatch(psCmd, /https?:|trim\.test|SECRET_|FAKE_SIG|token=|referer/i);

        // Copy bash/Termux command
        await click('.vrd-resource button', '自动去黑边');
        await click('.vrd-trim button', '复制 bash/Termux 命令');
        assert.equal(await inspect(`this.querySelector('.vrd-trim') === null`), true);
        const bashCmd = await page.evaluate(() => navigator.clipboard.readText());
        assert.match(bashCmd, /cropdetect=limit=24:round=2:reset=0/);
        assert.match(bashCmd, /crop=/);
        assert.match(bashCmd, / -n -i /);
        assert.match(bashCmd, /libx264/);
        assert.match(bashCmd, /HZvEFiIbcAAM9cO-trimmed\.mp4/);
        assert.doesNotMatch(bashCmd, /https?:|trim\.test|SECRET_|FAKE_SIG|token=|referer/i);

        assert.deepEqual(errors, [], `unexpected page errors: ${errors.join('; ')}`);
        console.log('[PASS] Browser closed-Shadow-DOM trim dialog + clipboard (PowerShell & bash/Termux)');
        return { psCmd, bashCmd };
    } finally {
        await browser.close();
    }
}

function verifyTrimmedOutput(sourcePath, outputPath, label) {
    assert.ok(fs.existsSync(outputPath), `${label}: output file missing`);
    assert.equal(sha256(fs.readFileSync(sourcePath)), expectedSha256, `${label}: original file modified`);
    const probe = probeMedia(outputPath);
    const v = probe.streams[0];
    assert.equal(probe.streams.length, 1);
    assert.equal(v.codec_name, 'h264');
    assert.equal(v.width, 320);
    assert.equal(v.height, 338);
    assert.equal(v.sample_aspect_ratio, '1:1');
    assert.equal(Number(v.nb_frames), 73);
    assert.ok(Math.abs(Number(probe.format.duration) - 4.87) < 0.05, `${label}: duration drift ${probe.format.duration}`);

    const edges = scanEdgeRows(outputPath);
    assert.equal(edges.frames, 73);
    assert.equal(edges.top0.darkFrames24, 0, `${label}: top0 still has dark frames`);
    assert.equal(edges.top0.meanLe20Frames, 0, `${label}: top0 still near-black`);
    assert.ok(edges.top0.meanY >= 40, `${label}: unexpected low top0 meanY=${edges.top0.meanY}`);
    assert.equal(edges.bottom0.darkFrames24, 0, `${label}: bottom0 has dark frames`);
    assert.equal(edges.bottom0.meanLe20Frames, 0, `${label}: bottom0 near-black`);
    console.log(`[PASS] ${label}: ${v.width}x${v.height}, ${v.nb_frames} frames, dur=${probe.format.duration}s, top0.meanY=${edges.top0.meanY} (dark=${edges.top0.darkFrames24}/73), bot0.meanY=${edges.bottom0.meanY} (dark=${edges.bottom0.darkFrames24}/73)`);
}

async function main() {
    const sample = ensureSample();
    const mp4Bytes = fs.readFileSync(sample);

    // 1. Verify source file properties & cropdetect
    const srcProbe = probeMedia(sample);
    const sv = srcProbe.streams[0];
    assert.deepEqual([sv.codec_name, sv.width, sv.height, sv.sample_aspect_ratio, sv.display_aspect_ratio, Number(sv.nb_frames)],
        ['h264', 320, 340, '1:1', '16:17', 73]);
    const cd = runCropdetect(sample);
    assert.equal(cd.last, '320:338:0:2', `expected cropdetect 320:338:0:2, got ${cd.last}`);
    const srcEdges = scanEdgeRows(sample);
    assert.equal(srcEdges.top0.meanLe20Frames, 73, 'expected all 73 frames to have near-black top row y=0');
    assert.ok(srcEdges.top0.meanY < 20 && srcEdges.top0.darkFrames24 >= 50, `unexpected source top0: ${JSON.stringify(srcEdges.top0)}`);
    assert.ok(srcEdges.top1.meanY < 32 && srcEdges.top2.meanY > 40, `unexpected source top1/top2 transition: ${srcEdges.top1.meanY} -> ${srcEdges.top2.meanY}`);
    assert.equal(srcEdges.bottom0.darkFrames24, 0);
    assert.equal(srcEdges.bottom0.meanLe20Frames, 0);
    console.log(`[PASS] Source verified: ${sv.width}x${sv.height}, cropdetect=${cd.last} (${cd.count} reports), src top0=${srcEdges.top0.meanY}(mean<=20:${srcEdges.top0.meanLe20Frames}/73), top1=${srcEdges.top1.meanY}, top2=${srcEdges.top2.meanY}, bot0=${srcEdges.bottom0.meanY}(dark=${srcEdges.bottom0.darkFrames24}/73)`);

    // 2. Verify browser dialog & clipboard copy
    const { psCmd, bashCmd } = await testBrowserCopy(mp4Bytes);

    // 3. Execute copied PowerShell command in isolated temp dir
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vrd-trim-regress-'));
    try {
        const psInput = path.join(workDir, 'HZvEFiIbcAAM9cO.mp4');
        const psOutput = path.join(workDir, 'HZvEFiIbcAAM9cO-trimmed.mp4');
        fs.copyFileSync(sample, psInput);

        const psRun = spawnSync('powershell.exe', ['-NoProfile', '-Command', psCmd], {
            cwd: workDir, encoding: 'utf8'
        });
        assert.equal(psRun.status, 0, `PowerShell trim command failed: ${psRun.stderr}\n${psRun.stdout}`);
        verifyTrimmedOutput(psInput, psOutput, 'PowerShell-copied');

        // Confirm -n refuses to overwrite existing output
        const sentinel = Buffer.from('SENTINEL_DO_NOT_OVERWRITE');
        fs.writeFileSync(psOutput, sentinel);
        const psReRun = spawnSync('powershell.exe', ['-NoProfile', '-Command', psCmd], {
            cwd: workDir, encoding: 'utf8'
        });
        assert.match(psReRun.stderr, /already exists|not overwriting/i, `expected ffmpeg -n refusal message, got: ${psReRun.stderr}`);
        assert.deepEqual(fs.readFileSync(psOutput), sentinel, 'output file was unexpectedly overwritten');
        console.log('[PASS] -n non-overwrite guard verified');

        // Also test Chinese filename with space via createTrimExport + PowerShell
        const { load } = require('./harness.cjs');
        const api = load();
        const cnItem = api.upsertResource({ url: 'https://cdn.test/clip.mp4' });
        cnItem.filename = '新年烟花 01.mp4';
        const cnPlan = api.createTrimExport(cnItem, 'powershell');
        const cnInput = path.join(workDir, cnPlan.input);
        const cnOutput = path.join(workDir, cnPlan.output);
        fs.copyFileSync(sample, cnInput);
        const cnRun = spawnSync('powershell.exe', ['-NoProfile', '-Command', cnPlan.command], {
            cwd: workDir, encoding: 'utf8'
        });
        assert.equal(cnRun.status, 0, `Chinese filename PowerShell command failed: ${cnRun.stderr}`);
        verifyTrimmedOutput(cnInput, cnOutput, 'PowerShell-Chinese-filename');

        // Optionally execute copied bash/Termux command if Git Bash / bash is installed
        const bashCandidates = [
            'C:/Program Files/Git/bin/bash.exe',
            'C:/Program Files/Git/usr/bin/bash.exe'
        ];
        const whereGit = spawnSync('where.exe', ['git'], { encoding: 'utf8' });
        if (whereGit.status === 0) {
            for (const line of whereGit.stdout.split(/\r?\n/).map(s => s.trim()).filter(Boolean)) {
                const gitRoot = path.dirname(path.dirname(line));
                bashCandidates.push(path.join(gitRoot, 'bin', 'bash.exe'), path.join(gitRoot, 'usr', 'bin', 'bash.exe'));
            }
        }
        const bashExe = bashCandidates.find(p => fs.existsSync(p));
        if (bashExe) {
            const bashDir = path.join(workDir, 'bash');
            fs.mkdirSync(bashDir, { recursive: true });
            const bashInput = path.join(bashDir, 'HZvEFiIbcAAM9cO.mp4');
            const bashOutput = path.join(bashDir, 'HZvEFiIbcAAM9cO-trimmed.mp4');
            fs.copyFileSync(sample, bashInput);
            const bashRun = spawnSync(bashExe, ['-c', bashCmd], {
                cwd: bashDir, encoding: 'utf8'
            });
            assert.equal(bashRun.status, 0, `bash trim command failed: ${bashRun.stderr}\n${bashRun.stdout}`);
            verifyTrimmedOutput(bashInput, bashOutput, 'bash-copied');
            // Confirm bash -n non-overwrite as well
            fs.writeFileSync(bashOutput, sentinel);
            const bashReRun = spawnSync(bashExe, ['-c', bashCmd], {
                cwd: bashDir, encoding: 'utf8'
            });
            assert.match(bashReRun.stderr, /already exists|not overwriting/i, `expected bash ffmpeg -n refusal message, got: ${bashReRun.stderr}`);
            assert.deepEqual(fs.readFileSync(bashOutput), sentinel, 'bash output was unexpectedly overwritten');
            console.log('[PASS] bash -n non-overwrite guard verified');
        } else {
            console.log('[INFO] Git Bash not found; skipped live bash execution');
        }

        console.log('ALL TRIM REGRESSION CHECKS PASSED');
    } finally {
        fs.rmSync(workDir, { recursive: true, force: true });
    }
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
