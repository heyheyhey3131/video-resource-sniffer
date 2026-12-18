// Regression for X GIF MP4s with non-square pixels or a non-identity tkhd matrix.
// Runs the real trimMp4BufferInBrowser path in Edge and verifies metadata survives.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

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
const source = fs.readFileSync(path.join(__dirname, '.local', 'x128', 'HZvEFiIbcAAM9cO.mp4'));
const rotation = [0, 0x00010000, 0, 0xffff0000, 0, 0, 0, 0, 0x40000000];

function patchMetadata({ sar = false, rotate = false }) {
    const bytes = Buffer.from(source);
    if (sar) {
        const pasp = bytes.indexOf('pasp');
        assert.ok(pasp >= 0, 'source must contain pasp');
        bytes.writeUInt32BE(2, pasp + 4);
        bytes.writeUInt32BE(1, pasp + 8);
    }
    if (rotate) {
        const tkhd = bytes.indexOf('tkhd');
        assert.ok(tkhd >= 0, 'source must contain tkhd');
        const version = bytes[tkhd + 4];
        const matrixOffset = tkhd + 4 + (version === 1 ? 52 : 40);
        for (let i = 0; i < rotation.length; i++) bytes.writeUInt32BE(rotation[i] >>> 0, matrixOffset + i * 4);
    }
    return bytes;
}

async function main() {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vrd-metadata-regression-'));
    const browser = await puppeteer.launch({
        executablePath: process.env.BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
    });
    try {
        const page = await browser.newPage();
        await page.setRequestInterception(true);
        page.on('request', req => {
            if (req.url() === 'https://page.test/') return req.respond({ contentType: 'text/html', body: '<body></body>' });
            return req.abort();
        });
        const userscript = fs.readFileSync(path.join(repoRoot, '视频资源嗅探下载.user.js'), 'utf8')
            .replace('    installMessageBridge();', '    window.__vrdTest = { trimMp4BufferInBrowser };\n    installMessageBridge();');
        assert.notEqual(userscript.includes('window.__vrdTest'), false);
        await page.evaluateOnNewDocument(userscript);
        await page.goto('https://page.test/');

        const cases = [
            { name: 'sar-2x1', options: { sar: true }, expectedSar: [2, 1], expectedMatrix: null },
            { name: 'rotation', options: { rotate: true }, expectedSar: [1, 1], expectedMatrix: rotation }
        ];
        for (const testCase of cases) {
            const input = patchMetadata(testCase.options);
            const result = await page.evaluate(async base64 => {
                const binary = atob(base64);
                const bytes = new Uint8Array(binary.length);
                for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
                try {
                    const out = await window.__vrdTest.trimMp4BufferInBrowser(bytes.buffer);
                    return { ok: true, bytes: Array.from(out.bytes), crop: out.crop, origW: out.origW, origH: out.origH };
                } catch (error) {
                    return { ok: false, error: String(error?.message || error) };
                }
            }, input.toString('base64'));
            assert.equal(result.ok, true, `${testCase.name}: ${result.error}`);
            assert.equal(result.crop.cropped, true);
            assert.deepEqual([result.crop.w, result.crop.h], [320, 338]);

            const output = Buffer.from(result.bytes);
            const outputPath = path.join(temp, `${testCase.name}.mp4`);
            fs.writeFileSync(outputPath, output);
            const api = load();
            const track = api.parseMp4Tracks(output).tracks[0];
            assert.deepEqual([track.sarWidth, track.sarHeight], testCase.expectedSar);
            if (testCase.expectedMatrix) assert.deepEqual(Array.from(track.matrix), testCase.expectedMatrix);
            const probe = JSON.parse(execFileSync('ffprobe', [
                '-v', 'error', '-select_streams', 'v:0', '-show_entries',
                'stream=width,height,sample_aspect_ratio', '-of', 'json', outputPath
            ], { encoding: 'utf8' }));
            assert.deepEqual([
                probe.streams[0].width,
                probe.streams[0].height,
                probe.streams[0].sample_aspect_ratio
            ], [320, 338, `${testCase.expectedSar[0]}:${testCase.expectedSar[1]}`]);
            console.log(`[PASS] ${testCase.name}: 320x338, SAR ${testCase.expectedSar.join(':')}, metadata preserved`);
        }
    } finally {
        await browser.close();
    }
    console.log('ALL METADATA EXPORT REGRESSION CHECKS PASSED');
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
