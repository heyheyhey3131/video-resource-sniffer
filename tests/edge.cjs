// Optional: puppeteer-core and Edge/Chrome. Uses a fresh, isolated browser.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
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
const { dir, media, sha256 } = require('./media.cjs');

const file = '视频资源嗅探下载.user.js';
const baseline = process.argv.includes('--baseline');
const script = baseline ? execFileSync('git', ['show', `7b29773:${file}`], { encoding: 'utf8' })
    : fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const instrumented = script.replace("mode: 'closed'", "mode: 'open'");

async function smoke(browser) {
    const p = await browser.newPage();
    const requests = [];
    await p.setRequestInterception(true);
    p.on('request', req => {
        const url = new URL(req.url());
        if (url.hostname === 'page.test' && url.pathname === '/') {
            return req.respond({ contentType: 'text/html', body: '<body></body>' });
        }
        const headers = { 'Access-Control-Allow-Origin': '*' };
        if (url.hostname === 'cdn.test') {
            requests.push([req.method(), url.pathname]);
            if (url.pathname === '/dash.mpd') {
                return req.respond({ headers, contentType: 'application/dash+xml',
                    body: '<MPD><Period><AdaptationSet mimeType="video/mp4"><Representation height="720"><BaseURL>direct.mp4</BaseURL></Representation></AdaptationSet></Period></MPD>' });
            }
            return req.respond({ headers, contentType: 'application/vnd.apple.mpegurl',
                body: '#EXTM3U\n#EXTINF:1,\npart.ts\n#EXT-X-ENDLIST' });
        }
        return req.abort();
    });
    await p.evaluateOnNewDocument(instrumented);
    await p.goto('https://page.test/');
    await p.evaluate(async () => {
        const section = document.createElement('section');
        document.body.append(section);
        section.innerHTML = '<a data-url="test.mov"></a><script type="application/ld+json"></script>';
        section.querySelector('script').textContent = '{"contentUrl":"https://cdn.test/embed.webm"}';
        const xhr = new XMLHttpRequest();
        for (const path of ['dash.mpd', 'index.m3u8']) {
            await new Promise((resolve, reject) => {
                xhr.open('GET', `https://cdn.test/${path}`);
                xhr.onload = resolve;
                xhr.onerror = reject;
                xhr.send();
            });
        }
    });
    await p.waitForSelector('pierce/.vrd-fab');
    const results = await p.evaluate(() => {
        const root = document.querySelector('[data-video-resource-sniffer]').shadowRoot;
        root.querySelector('.vrd-fab').click();
        return Array.from(root.querySelectorAll('.vrd-resource'), row => ({
            path: new URL(row.querySelector('a').href).pathname, download: row.textContent.includes('下载视频')
        }));
    });
    assert.deepEqual(results.map(r => r.path).sort(), ['/dash.mpd', '/direct.mp4', '/embed.webm', '/index.m3u8', '/test.mov']);
    assert.ok(results.find(r => r.path === '/index.m3u8').download);
    assert.deepEqual(requests, [['GET', '/dash.mpd'], ['GET', '/index.m3u8']]);
    console.log('Browser DOM, XHR reuse, DASH, HLS and anonymous CORS smoke passed');
    await p.close();
}

async function main() {
    fs.mkdirSync(dir, { recursive: true });
    const browser = await puppeteer.launch({
        executablePath: process.env.BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
    });
    try {
        const p = await browser.newPage();
        const label = baseline ? 'baseline' : 'current';
        const cdp = await browser.target().createCDPSession();
        const downloads = fs.mkdtempSync(path.join(dir, `${label}-`));
        await cdp.send('Browser.setDownloadBehavior', {
            behavior: 'allow', downloadPath: downloads, eventsEnabled: true
        });
        let selected, complete;
        cdp.on('Browser.downloadWillBegin', e => { selected = e.url; });
        cdp.on('Browser.downloadProgress', e => { complete = e.state === 'completed'; });
        p.on('pageerror', e => console.error(e.message));
        await p.setViewport({ width: 900, height: 900 });
        // Same-origin video document permits the real <a download> fallback without GM.
        await p.goto(media, { waitUntil: 'domcontentloaded' });
        await p.waitForFunction(() => document.querySelector('video')?.videoWidth === 258);
        await p.addScriptTag({ content: instrumented });
        await p.waitForSelector('pierce/.vrd-fab');
        await p.evaluate(() => {
            const root = document.querySelector('[data-video-resource-sniffer]').shadowRoot;
            root.querySelector('.vrd-fab').click();
            const actions = [...root.querySelectorAll('.vrd-resource button')];
            actions.find(b => b.textContent === '下载').click();
        });
        for (let i = 0; i < 100 && !complete; i++) await wait(100);
        assert.equal(selected, media);
        assert.equal(complete, true);
        const files = fs.readdirSync(downloads);
        assert.equal(files.length, 1);
        const bytes = fs.readFileSync(path.join(downloads, files[0]));
        fs.writeFileSync(path.join(dir, `${label}.mp4`), bytes);
        console.log(label, await browser.version(), bytes.length, sha256(bytes));
        // Measure on a normal HTML document, not Chromium's special full-page media viewer.
        await p.goto('about:blank');
        await p.setContent(`<video muted src="${media}"></video>`);
        await p.addScriptTag({ content: instrumented });
        await p.waitForSelector('pierce/.vrd-fab');
        await p.evaluate(() => {
            const root = document.querySelector('[data-video-resource-sniffer]').shadowRoot;
            root.querySelector('.vrd-fab').click();
            [...root.querySelectorAll('.vrd-resource button')].find(b => b.textContent.includes('在线播放')).click();
        });
        await p.waitForFunction(() => document.querySelector('[data-video-resource-sniffer]')
            .shadowRoot.querySelector('.vrd-player-video')?.videoWidth > 0);
        for (const [width, height] of [[900, 1060], [900, 900], [390, 844], [844, 390]]) {
            await p.setViewport({ width, height });
            const info = await p.evaluate(() => {
                const v = document.querySelector('[data-video-resource-sniffer]').shadowRoot.querySelector('.vrd-player-video');
                const box = v.parentElement.getBoundingClientRect();
                const gap = Math.max(0, box.width - v.getBoundingClientRect().height * v.videoWidth / v.videoHeight) / 2;
                return { width: box.width, height: box.height, gap, fit: getComputedStyle(v).objectFit };
            });
            console.log(width, height, info);
            if (!baseline) assert.ok(info.gap < 1 && info.width > 0 && info.height > 0 && info.fit === 'contain');
        }
        if (!baseline) await smoke(browser);
    } finally { await browser.close(); }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
