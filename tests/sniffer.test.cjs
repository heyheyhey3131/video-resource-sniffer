const { test } = require('node:test');
const assert = require('node:assert/strict');
const { webcrypto } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');
const { load, playlist } = require('./harness.cjs');

const vod = '#EXT-X-PLAYLIST-TYPE:VOD\n#EXTINF:2,\ns.ts';
test('player fit is opt-in, local-only and never embeds URL or shell syntax', () => {
    const a = load();
    const item = a.upsertResource({ url: 'https://video.twimg.com/tweet_video/clip.mp4?private=hidden' });
    const plan = a.createFitExport(item, 552, 428);
    assert.equal(plan.input, 'clip.mp4');
    assert.doesNotMatch(plan.command, /hidden|https:/);
    assert.match(plan.command, /-n -i "\.\/clip\.mp4"/);
    assert.match(plan.command, /clip-fit-552x428\.mp4/);
    assert.equal(item.url, 'https://video.twimg.com/tweet_video/clip.mp4?private=hidden');
    for (const w of [NaN, 0, 3, 553, 552.5, 5000, '552;exit']) assert.equal(a.createFitExport(item, w, 428), null);
    item.filename = '$(bad)%var%`cmd`.mp4';
    const safe = a.createFitExport(item, 552, 428);
    assert.equal(safe.input, 'input.mp4');
    assert.doesNotMatch(safe.command, /bad|var|cmd/);
    item.drm = true;
    assert.equal(a.createFitExport(item, 552, 428), null);
});

test('auto trim export is opt-in, local-only, supports PowerShell and bash, and blocks unsafe/protected inputs', async () => {
    const a = load({ fetch: async () => new Response('part') });
    const item = a.upsertResource({
        url: 'https://video.twimg.com/tweet_video/HZvEFiIbcAAM9cO.mp4?token=SECRET_TOKEN&sig=123',
        referrer: 'https://x.com/handz18/status/2133514538620465587?a=SECRET_REF'
    });

    for (const shell of ['powershell', 'bash']) {
        const plan = a.createTrimExport(item, shell);
        assert.ok(plan, `expected trim plan for ${shell}`);
        assert.equal(plan.input, 'HZvEFiIbcAAM9cO.mp4');
        assert.equal(plan.output, 'HZvEFiIbcAAM9cO-trimmed.mp4');
        assert.equal(plan.shell, shell);
        assert.match(plan.command, /cropdetect=limit=24:round=2:reset=0/);
        assert.match(plan.command, /crop=/);
        assert.match(plan.command, / -n -i /);
        assert.match(plan.command, /libx264/);
        assert.match(plan.command, /HZvEFiIbcAAM9cO-trimmed\.mp4/);
        assert.doesNotMatch(plan.command, /https?:|video\.twimg\.com|SECRET_TOKEN|SECRET_REF|Referer|sig=123/i);
    }
    assert.equal(a.createTrimExport(item).shell, 'powershell');
    for (const badShell of ['', 'cmd', 'pwsh', 'bash;rm']) assert.equal(a.createTrimExport(item, badShell), null);

    // Chinese filename with spaces and hyphens
    item.filename = '新年烟花 01-测试.mp4';
    for (const shell of ['powershell', 'bash']) {
        const cn = a.createTrimExport(item, shell);
        assert.equal(cn.input, '新年烟花 01-测试.mp4');
        assert.equal(cn.output, '新年烟花 01-测试-trimmed.mp4');
        assert.match(cn.command, /新年烟花 01-测试\.mp4/);
        assert.match(cn.command, /新年烟花 01-测试-trimmed\.mp4/);
    }

    // Dangerous filenames must fall back to safe input.mp4 without leaking payloads
    for (const dangerous of ['$(whoami)%var%`id`.mp4', "a';rm -rf /.mp4", '../escape.mp4', '-leading.mp4', '.hidden.mp4']) {
        item.filename = dangerous;
        for (const shell of ['powershell', 'bash']) {
            const safe = a.createTrimExport(item, shell);
            assert.equal(safe.input, 'input.mp4');
            assert.equal(safe.output, 'input-trimmed.mp4');
            assert.doesNotMatch(safe.command, /whoami|escape|leading|hidden|rm -rf/);
        }
    }

    // Protected / live / downloading / non-mp4 / image resources must be rejected
    item.filename = 'ok.mp4';
    item.drm = true;
    assert.equal(a.createTrimExport(item, 'powershell'), null);
    assert.equal(a.createTrimExport(item, 'bash'), null);
    item.drm = false;
    item.live = true;
    assert.equal(a.createTrimExport(item, 'powershell'), null);
    item.live = false;
    item.downloadState = 'downloading';
    assert.equal(a.createTrimExport(item, 'powershell'), null);
    item.downloadState = '';

    const webm = a.upsertResource({ url: 'https://cdn.test/clip.webm' });
    assert.equal(a.createTrimExport(webm, 'powershell'), null);
    const img = a.upsertResource({ url: 'https://cdn.test/thumb.jpg' });
    assert.equal(a.createTrimExport(img, 'powershell'), null);

    // Unsaved HLS / master / audio / I-frame must be rejected; saved HLS mp4/ts allowed
    const master = a.upsertResource({ url: 'https://cdn.test/hls/master.m3u8' });
    a.parseHlsManifest(master, `#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,NAME="aac",URI="audio.m3u8"
#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=500000,URI="iframe.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=640x360
main.m3u8`);
    assert.equal(a.createTrimExport(master, 'powershell'), null);
    const mainVar = a.resources.get('https://cdn.test/hls/main.m3u8');
    const audioVar = a.resources.get('https://cdn.test/hls/audio.m3u8');
    const iframeVar = a.resources.get('https://cdn.test/hls/iframe.m3u8');
    assert.equal(a.createTrimExport(mainVar, 'powershell'), null);
    a.parseHlsManifest(mainVar, '#EXTM3U\n' + vod);
    a.parseHlsManifest(audioVar, '#EXTM3U\n' + vod);
    a.parseHlsManifest(iframeVar, '#EXTM3U\n' + vod);
    assert.equal(a.createTrimExport(mainVar, 'powershell'), null);
    await a.downloadHlsVideo(mainVar);
    await a.downloadHlsVideo(audioVar);
    await a.downloadHlsVideo(iframeVar);
    const savedTs = a.createTrimExport(mainVar, 'powershell');
    assert.equal(savedTs.input, 'main.ts');
    assert.equal(savedTs.output, 'main-trimmed.mp4');
    assert.equal(a.createTrimExport(audioVar, 'powershell'), null);
    assert.equal(a.createTrimExport(iframeVar, 'powershell'), null);
    a.releasePreparedDownload(mainVar);
    assert.equal(a.createTrimExport(mainVar, 'powershell'), null);
});

test('X HLS variants require a saved video, never a master, audio rendition or protected stream', async () => {
    const a = load({ fetch: async () => new Response('part') });
    for (const type of ['ext_tw_video', 'amplify_video']) {
        const root = `https://video.twimg.com/${type}/123/`;
        const master = a.upsertResource({ url: root + 'master.m3u8' });
        a.parseHlsManifest(master, `#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,NAME="aac",URI="audio.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=400000,RESOLUTION=640x360
low.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=1280x720
high.m3u8`);
        const fit = item => a.createFitExport(item, 640, 480);
        assert.equal(fit(master), null);
        for (const name of ['low', 'high', 'audio']) {
            const variant = a.resources.get(root + name + '.m3u8');
            assert.equal(fit(variant), null);
            a.parseHlsManifest(variant, '#EXTM3U\n' + vod.replace('s.ts', 's.m4s'));
            await a.downloadHlsVideo(variant);
            assert.equal(variant.readyDownloadBlob.size, 4);
            if (name === 'audio') assert.equal(fit(variant), null);
            else assert.equal(fit(variant).input, `${name}.mp4`);
            a.releasePreparedDownload(variant);
            assert.equal(fit(variant), null);
        }
    }
});

test('URL normalization, fragments, escaped queries and duplicate sources', () => {
    const a = load();
    a.extractMediaUrls(String.raw`["https:\/\/cdn.test\/v.mp4?a=1\u0026b=2","../a.mov","./b.webm","https%3A%2F%2Fcdn.test%2Fa.m3u8"]`, 'https://cdn.test/sub/x.json');
    const v = a.upsertResource({ url: 'https://cdn.test/v.mp4?a=1&amp;b=2#t=3', source: 'DOM' });
    assert.equal(a.resources.size, 4);
    assert.equal(v.sources.size, 2);
    assert.equal(a.upsertResource({ url: '/preview.mp4.jpg' }).kind, 'image');
    assert.equal(a.normalizeUrl('javascript:void(0)'), '');
    assert.equal(a.normalizeUrl('blob:https://page.test/sample'), '');
    assert.equal(a.upsertResource({ url: '/video.m4s', mime: 'video/mp4' }), null);
    assert.equal(a.safeReferrer({ url: v.url, referrer: 'https://page.test:443/a?x=1' }), 'https://page.test/');
    assert.equal(a.safeReferrer({ url: v.url, referrer: 'https://page.test.other/a' }), '');
});

test('master ordering keeps I-frames and alternate audio behind full variants', () => {
    const a = load();
    const master = playlist(a, `#EXT-X-MEDIA:TYPE=AUDIO,NAME="main",URI="audio.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=400000,RESOLUTION=640x360
low.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=1200000,CODECS="avc1.64001f,mp4a.40.2",RESOLUTION=1280x720
high.m3u8
#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=2000000,URI="frames.m3u8"`);
    const items = [...a.resources.values()].sort(a.compareResources);
    assert.equal(items.length, 5);
    assert.equal(items[0].url, 'https://cdn.test/high.m3u8');
    assert.equal(items[0].quality, '1280x720');
    assert.equal(items[0].codecs, 'avc1.64001f,mp4a.40.2');
    assert.equal(a.canDownloadHlsVideo(master), false);
    assert.equal(a.canDownloadHlsVideo(playlist(a, '#EXT-X-KEY:METHOD=SAMPLE-AES,URI="k"\n' + vod)), false);
    assert.equal(a.canDownloadHlsVideo(playlist(a, '#EXT-X-KEY:METHOD=AES-128,KEYFORMAT="protected",URI="k"\n' + vod, 'other.m3u8')), false);
});

test('VOD cache restores segment filtering; live updates invalidate stale state', () => {
    const a = load();
    const v = playlist(a, vod.replace('s.ts', 'part.mp4'));
    assert.equal(a.canDownloadHlsVideo(v), true);
    a.clearAllResources();
    const restored = a.upsertResource({ url: v.url });
    assert.equal(restored.duration, 2);
    assert.equal(a.upsertResource({ url: 'https://cdn.test/part.mp4' }), null);
    a.parseHlsManifest(restored, '#EXTM3U\n#EXTINF:1,\nnew.ts');
    assert.equal(restored.live, true);
    assert.equal(restored.duration, 1);
    a.clearAllResources();
    assert.equal(a.upsertResource({ url: v.url }).manifestText, '');
});

test('MAP/BYTERANGE, clear lead, key rotation, sequence IV and METHOD=NONE', () => {
    const a = load();
    const item = playlist(a, `#EXT-X-MEDIA-SEQUENCE:41
#EXT-X-MAP:URI="file.mp4",BYTERANGE="4@0"
#EXTINF:1,
#EXT-X-BYTERANGE:12@4
file.mp4
#EXT-X-KEY:METHOD=AES-128,URI="one"
#EXTINF:1,
#EXT-X-BYTERANGE:16
file.mp4
#EXT-X-KEY:METHOD=AES-128,URI="two",IV=0x42
#EXT-X-MAP:URI="init.mp4"
#EXTINF:1,
two.m4s
#EXT-X-KEY:METHOD=NONE
#EXTINF:1,
clear.m4s
#EXT-X-ENDLIST`);
    const { parts, extension, segmentCount } = a.createHlsDownloadPlan(item);
    assert.equal(extension, 'mp4');
    assert.equal(segmentCount, 4);
    assert.deepEqual(Array.from(parts.slice(0, 3), p => p.range), ['bytes=0-3', 'bytes=4-15', 'bytes=16-31']);
    assert.ok(!parts[1].keyUri && !parts[5].keyUri);
    assert.equal(parts[2].seq, 42);
    assert.equal(parts[3].keyUri, 'https://cdn.test/two');
    assert.equal(a.parseAesIv(parts[3].keyIv)[15], 66);
    assert.equal(a.parseAesIv('', 2 ** 32 + 42)[11], 1);
    assert.throws(() => a.createHlsDownloadPlan(playlist(a, vod.replace('s.ts', '#EXT-X-BYTERANGE:0@0\ns.ts'))), /BYTERANGE/);
});

test('strip wrapped TS once, preserve unrelated sync bytes in fMP4', () => {
    const a = load();
    const ts = Buffer.alloc(188 * 3);
    ts[0] = ts[188] = ts[376] = 0x47;
    ts[100] = 0x3b;
    for (const head of [Buffer.from('GIF89a;'), Buffer.from('89504e470000000049454e4400000000', 'hex'), Buffer.from('ffd8ff00ffd9', 'hex')]) {
        const wrapped = Uint8Array.from(Buffer.concat([head, ts])).buffer;
        assert.deepEqual(Buffer.from(a.unwrapImageSegment(wrapped)), ts);
    }
    const mp4 = Uint8Array.from(Buffer.concat([Buffer.from('0000moof'), ts])).buffer;
    assert.equal(a.unwrapImageSegment(mp4), mp4);
});

test('fetch hook preserves original Promise and body; internal manifest fetch is not cloned', async () => {
    const body = '#EXTM3U\n' + vod;
    let count = 0;
    const response = new Response(body);
    const result = Promise.resolve(response);
    const a = load({ fetch: () => {
        if (++count === 1) return result;
        const internal = new Response(body);
        internal.clone = () => { throw Error('unexpected clone'); };
        return Promise.resolve(internal);
    } });
    a.installFetchHook(a.context);
    assert.equal(a.context.fetch('/movie.m3u8'), result);
    assert.equal(await (await result).text(), body);
    await wait(20);
    assert.equal(a.resources.get('https://page.test/movie.m3u8').segmentCount, 1);
    assert.equal(count, 1);
    const second = a.upsertResource({ url: '/second.m3u8' });
    await a.requestManifest(second);
    assert.equal(second.segmentCount, 1);
    assert.equal(count, 2);
    await assert.rejects(a.readResponseTextLimited(new Response('abc'), 2), /过大/);
    assert.equal(await a.readResponseTextLimited(new Response('abc'), 3), 'abc');
});

test('cancellation aborts all pending requests and never publishes a partial blob', async () => {
    let started = 0, cancelled = 0;
    const a = load({ fetch: (_, { signal }) => new Promise((_, reject) => {
        started++;
        signal.addEventListener('abort', () => { cancelled++; reject(signal.reason); });
    }) });
    const item = playlist(a, vod + '\n#EXTINF:1,\nb.ts');
    const task = a.downloadHlsVideo(item);
    await wait(0);
    a.cancelHlsDownload(item);
    await task;
    assert.equal(started, 2);
    assert.equal(cancelled, started);
    assert.equal(item.readyDownloadUrl, '');
    assert.match(item.downloadMessage, /取消/);
});

test('concurrent manifest requests coalesce, respect redirect base and charset; abort detaches', async () => {
    let calls = 0;
    const a = load({ GM_xmlhttpRequest(opts) {
        calls++;
        assert.equal(opts.anonymous, true);
        assert.equal(Object.keys(opts.headers).length, 0);
        const response = Uint8Array.from(Buffer.from('#EXTM3U\n' + vod.replace('s.ts', 'é.ts'), 'latin1')).buffer;
        setImmediate(() => opts.onload({ status: 200, response, finalUrl: 'https://cdn.test/sub/real.m3u8',
            responseHeaders: 'Content-Type: application/x-mpegURL; charset="windows-1252"' }));
        return { abort() { opts.onabort(); } };
    } });
    const item = a.upsertResource({ url: 'https://cdn.test/index.m3u8' });
    await Promise.all([a.requestManifest(item), a.requestManifest(item)]);
    assert.equal(calls, 1);
    assert.equal(a.createHlsDownloadPlan(item).parts[0].url, 'https://cdn.test/sub/%C3%A9.ts');
    const pending = a.requestManifest(item);
    a.clearAllResources();
    await pending;
    assert.equal(a.resources.size, 0);
});

test('GM transport fallback retains Range, rejects 200 and truncated 206', async () => {
    const opts = [];
    let status = 200;
    const a = load({ GM_xmlhttpRequest(o) { opts.push(o); o.onerror(); },
        fetch: async (_, o) => { opts.push(o); return new Response('abc', { status }); } });
    const request = range => a.requestMedia('https://cdn.test/file', range, new AbortController().signal);
    await assert.rejects(request('bytes=2-4'), /范围/);
    assert.equal(opts.length, 2);
    for (const o of opts) assert.deepEqual({ ...o.headers }, { Range: 'bytes=2-4' });
    assert.equal(opts[1].credentials, 'same-origin');
    status = 206;
    await assert.rejects(request('bytes=2-5'), /长度/);
    assert.equal((await request('bytes=2-4')).byteLength, 3);
});

test('real AES-CBC, ordered bounded concurrency, one key fetch/import per download', async () => {
    const raw = webcrypto.getRandomValues(new Uint8Array(16));
    const key = await webcrypto.subtle.importKey('raw', raw, 'AES-CBC', false, ['encrypt']);
    let imports = 0, requests = 0, active = 0, peak = 0;
    const a = load({ crypto: { subtle: {
        importKey(...args) { imports++; return webcrypto.subtle.importKey(...args); },
        decrypt: webcrypto.subtle.decrypt.bind(webcrypto.subtle)
    } }, fetch: async url => {
        if (url.endsWith('/key')) { requests++; await wait(10); return new Response(raw); }
        const n = Number(new URL(url).pathname.slice(1));
        peak = Math.max(peak, ++active);
        await wait(n === 1 ? 25 : 1);
        const iv = new Uint8Array(16);
        iv[15] = n;
        const bytes = await webcrypto.subtle.encrypt({ name: 'AES-CBC', iv }, key, Uint8Array.of(n));
        active--;
        return new Response(bytes);
    } });
    const numbers = Array.from({ length: 9 }, (_, i) => i + 1);
    const parts = numbers.map(seq => ({ url: `https://cdn.test/${seq}`, seq,
        keyMethod: 'AES-128', keyUri: 'https://cdn.test/key' }));
    for (let run = 1; run <= 2; run++) {
        const out = [];
        await a.streamHlsParts(parts, new AbortController().signal, b => out.push(new Uint8Array(b)[0]));
        assert.deepEqual(out, numbers);
        assert.equal(imports, run);
        assert.equal(requests, run);
        assert.equal(peak, 4);
    }
});

test('Via waits for user; OPFS retained until release, aborted on missing part', async () => {
    let removed = 0, aborted = 0, status = 200;
    const writer = { async write() {}, async close() {}, async abort() { aborted++; } };
    const handle = { async createWritable() { return writer; }, async getFile() { return new Blob(['abc']); } };
    const root = { async getFileHandle() { return handle; }, async removeEntry() { removed++; } };
    const a = load({ navigator: { userAgent: 'Via', storage: { async getDirectory() { return root; } } },
        fetch: async () => new Response('abc', { status }) });
    const item = playlist(a, vod);
    await a.downloadHlsVideo(item);
    assert.equal(item.readyDownloadBlob.size, 3);
    assert.equal(removed, 0);
    a.releasePreparedDownload(item);
    assert.equal(removed, 1);
    status = 404;
    await a.downloadHlsVideo(item);
    assert.match(item.downloadMessage, /404/);
    assert.equal(item.readyDownloadUrl, '');
    assert.equal(aborted, 1);
    assert.equal(removed, 2);
});

test('player layout computes exact pixel sizes without CSS var/dvh dependencies', () => {
    const a = load();
    const css = a.createUiStyles();
    assert.doesNotMatch(css, /--vrd-ratio/);
    assert.doesNotMatch(css, /\bdv[wh]\b/);
    assert.doesNotMatch(css, /calc\([^)]*var\(/);

    // Fallback 16:9 before metadata arrives
    const initial = a.computePlayerLayout({ viewportWidth: 390, viewportHeight: 844, videoWidth: 0, videoHeight: 0, headerHeight: 53 });
    assert.equal(initial.fitMode, 'contain');
    assert.ok(Math.abs(initial.ratio - 16 / 9) < 1e-6);
    assert.ok(initial.dialogW <= 390 && initial.dialogH <= 844);

    // 544x428 across portrait, landscape, short viewport, desktop cap and fractional DPR borders
    const cases = [
        [360, 800, 2, 2],
        [390, 844, 2, 2],
        [412, 915, 1.4545, 1.4545],
        [844, 390, 2, 2],
        [800, 360, 2, 2],
        [915, 412, 1.4545, 1.4545],
        [600, 320, 2, 2],
        [1280, 720, 2, 2],
        [1920, 1080, 2, 2]
    ];
    for (const [vpW, vpH, bX, bY] of cases) {
        const contain = a.computePlayerLayout({
            viewportWidth: vpW, viewportHeight: vpH,
            videoWidth: 544, videoHeight: 428,
            headerHeight: 53, borderX: bX, borderY: bY, mode: 'contain'
        });
        assert.ok(contain.dialogW <= 860, `dialogW ${contain.dialogW} exceeds 860 on ${vpW}x${vpH}`);
        assert.ok(contain.dialogW <= vpW, `dialogW ${contain.dialogW} exceeds viewport ${vpW}`);
        assert.ok(contain.dialogH <= vpH, `dialogH ${contain.dialogH} exceeds viewport ${vpH}`);
        assert.ok(contain.videoW <= contain.videoH * (544 / 428) + 1e-6, `contain pillarbox risk on ${vpW}x${vpH}`);
        assert.ok(Math.abs(contain.videoW / contain.videoH - 544 / 428) < 0.01, `ratio drift on ${vpW}x${vpH}`);

        const cover = a.computePlayerLayout({
            viewportWidth: vpW, viewportHeight: vpH,
            videoWidth: 544, videoHeight: 428,
            headerHeight: 53, borderX: bX, borderY: bY, mode: 'cover'
        });
        assert.equal(cover.fitMode, 'cover');
        assert.ok(cover.dialogW <= 860 && cover.dialogW <= vpW && cover.dialogH <= vpH);
        assert.ok(cover.videoW >= contain.videoW && cover.videoH >= contain.videoH);
    }
});
