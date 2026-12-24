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

test('media processing reads fetch bodies with a hard byte cap', async () => {
    const body = new ReadableStream({
        start(controller) {
            controller.enqueue(new Uint8Array([1, 2, 3]));
            controller.enqueue(new Uint8Array([4, 5]));
            controller.close();
        }
    });
    const a = load({ fetch: async () => new Response(body) });
    await assert.rejects(
        a.requestMedia('https://cdn.test/large.mp4', '', new AbortController().signal, false, 4),
        /超过 1 MiB/
    );
    const exact = load({ fetch: async () => new Response('abc') });
    assert.equal((await exact.requestMedia('https://cdn.test/small.mp4', '', new AbortController().signal, false, 3)).byteLength, 3);

    let gmAborted = 0;
    const gm = load({ GM_xmlhttpRequest(options) {
        setImmediate(() => options.onprogress({ loaded: 5 }));
        return { abort() { gmAborted++; } };
    } });
    await assert.rejects(
        gm.requestMedia('https://cdn.test/large.mp4', '', new AbortController().signal, false, 4),
        /超过 1 MiB/
    );
    assert.equal(gmAborted, 1);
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

test('X animated_gif detection, in-browser export guards, and non-overwriting output filenames', () => {
    const a = load();
    assert.equal(a.isTwitterAnimatedGifUrl('https://video.twimg.com/tweet_video/HZvEFiIbcAAM9cO.mp4'), true);
    assert.equal(a.isTwitterAnimatedGifUrl('https://video.twimg.com/tweet_video/HZvEFiIbcAAM9cO.mp4?tag=12'), true);
    assert.equal(a.isTwitterAnimatedGifUrl('https://video.twimg.com/ext_tw_video/123/pu/vid/720x720/a.mp4'), false);
    assert.equal(a.isTwitterAnimatedGifUrl('https://pbs.twimg.com/tweet_video_thumb/HZvEFiIbcAAM9cO.jpg'), false);
    assert.equal(a.isTwitterAnimatedGifUrl('https://cdn.test/tweet_video/fake.mp4'), false);

    const gifItem = a.upsertResource({ url: 'https://video.twimg.com/tweet_video/HZvEFiIbcAAM9cO.mp4' });
    assert.equal(gifItem.twitterGif, true);
    assert.equal(a.canProcessMp4InBrowser(gifItem), true);
    assert.equal(a.canExportGifInBrowser(gifItem), true);
    assert.equal(a.processedOutputFilename(gifItem, 'gif', true), 'HZvEFiIbcAAM9cO.gif');
    assert.equal(a.processedOutputFilename(gifItem, 'trim-mp4', true), 'HZvEFiIbcAAM9cO-trimmed.mp4');
    assert.equal(a.processedOutputFilename(gifItem, 'trim-mp4', false), 'HZvEFiIbcAAM9cO-untrimmed.mp4');

    const regularMp4 = a.upsertResource({ url: 'https://cdn.test/movie.mp4', duration: 120 });
    assert.equal(regularMp4.twitterGif, false);
    assert.equal(a.canProcessMp4InBrowser(regularMp4), true);
    assert.equal(a.canExportGifInBrowser(regularMp4), false);

    const shortMp4 = a.upsertResource({ url: 'https://cdn.test/short.mp4', duration: 5 });
    assert.equal(a.canExportGifInBrowser(shortMp4), true);

    gifItem.drm = true;
    assert.equal(a.canProcessMp4InBrowser(gifItem), false);
    assert.equal(a.canExportGifInBrowser(gifItem), false);
    gifItem.drm = false;
    gifItem.live = true;
    assert.equal(a.canProcessMp4InBrowser(gifItem), false);
    gifItem.live = false;
    gifItem.processState = 'detecting';
    assert.equal(a.canProcessMp4InBrowser(gifItem), false);
});

test('crop detector matches FFmpeg cropdetect(limit=24, round=2) and guards dark/multi-frame scenes', () => {
    const a = load();
    // Case 1: top row dark (Y=17 <= 24), row 1 transition (Y=30 > 24), rest bright (Y=50) -> round=2 crops y=2, h=338
    const d1 = a.createCropDetector(320, 340, 24, 2);
    const y1 = new Uint8Array(320 * 340).fill(50);
    y1.fill(17, 0, 320);
    y1.fill(30, 320, 640);
    d1.updateFromLuma(y1, 320, 0);
    assert.deepEqual({ ...d1.finish() }, { x: 0, y: 2, w: 320, h: 338, cropped: true });

    // Case 2: rightmost column dark (334x320, col 333 Y=20 <= 24) -> round=2 crops w=332
    const d2 = a.createCropDetector(334, 320, 24, 2);
    const y2 = new Uint8Array(334 * 320).fill(70);
    for (let r = 0; r < 320; r++) y2[r * 334 + 333] = 20;
    d2.updateFromLuma(y2, 334, 0);
    assert.deepEqual({ ...d2.finish() }, { x: 0, y: 0, w: 332, h: 320, cropped: true });

    // Case 3: clean borderless frame -> no crop
    const d3 = a.createCropDetector(320, 320, 24, 2);
    d3.updateFromLuma(new Uint8Array(320 * 320).fill(90), 320, 0);
    assert.deepEqual({ ...d3.finish() }, { x: 0, y: 0, w: 320, h: 320, cropped: false });

    // Case 4: multi-frame union prevents false crop when later frame has bright top rows
    const d4 = a.createCropDetector(64, 64, 24, 2);
    const darkTop = new Uint8Array(64 * 64).fill(80);
    darkTop.fill(16, 0, 64 * 8);
    d4.updateFromLuma(darkTop, 64, 0);
    d4.updateFromLuma(new Uint8Array(64 * 64).fill(80), 64, 0);
    assert.deepEqual({ ...d4.finish() }, { x: 0, y: 0, w: 64, h: 64, cropped: false });

    // Case 5: all-black frame safety guard refuses cropping everything away
    const d5 = a.createCropDetector(64, 64, 24, 2);
    d5.updateFromLuma(new Uint8Array(64 * 64).fill(16), 64, 0);
    assert.deepEqual({ ...d5.finish() }, { x: 0, y: 0, w: 64, h: 64, cropped: false });
});

test('pure-JS MP4 muxer + demuxer roundtrip (with passthrough audio) and GIF89a encoder', async () => {
    const a = load();
    const fakeAvcC = Uint8Array.from([1, 0x4d, 0x40, 0x15, 0xff, 0xe1, 0, 4, 0x67, 0x4d, 0x40, 0x15, 1, 0, 2, 0x68, 0xee]);
    const chunks = [
        { data: Uint8Array.from([0, 0, 0, 2, 0x65, 0x88]), durationTicks: 7, isKey: true },
        { data: Uint8Array.from([0, 0, 0, 2, 0x41, 0x9a]), durationTicks: 6, isKey: false }
    ];
    const muxed = a.buildMp4Mux({ width: 320, height: 338, timescale: 100, videoChunks: chunks, avcC: fakeAvcC });
    assert.equal(Buffer.from(muxed.subarray(4, 8)).toString('ascii'), 'ftyp');
    const moovPos = Buffer.from(muxed).indexOf('moov');
    const mdatPos = Buffer.from(muxed).indexOf('mdat');
    assert.ok(moovPos > 0 && mdatPos > moovPos, 'expected +faststart moov before mdat');

    const parsed = a.parseMp4Tracks(muxed);
    assert.equal(parsed.tracks.length, 1);
    const v = parsed.tracks[0];
    assert.equal(v.handler, 'vide');
    assert.equal(v.width, 320);
    assert.equal(v.height, 338);
    assert.equal(v.codec, 'avc1.4d4015');
    assert.equal(v.samples.length, 2);
    assert.deepEqual(Array.from(v.samples, s => s.duration), [7, 6]);
    assert.deepEqual(Array.from(v.samples, s => s.isKey), [true, false]);

    // Encode a 2-frame 16x16 GIF89a and verify headers, NETSCAPE2.0 loop, PAR=49, and trailer 0x3B
    const f1 = new Uint8Array(16 * 16 * 4);
    const f2 = new Uint8Array(16 * 16 * 4);
    for (let i = 0; i < 16 * 16; i++) {
        f1[i * 4] = 220; f1[i * 4 + 1] = 80; f1[i * 4 + 2] = 40; f1[i * 4 + 3] = 255;
        f2[i * 4] = 40; f2[i * 4 + 1] = 160; f2[i * 4 + 2] = 220; f2[i * 4 + 3] = 255;
    }
    const gif = await a.encodeAnimatedGif([f1, f2], 16, 16, [7, 6]);
    assert.equal(Buffer.from(gif.subarray(0, 6)).toString('ascii'), 'GIF89a');
    assert.equal(gif[6] | (gif[7] << 8), 16);
    assert.equal(gif[8] | (gif[9] << 8), 16);
    assert.equal(gif[12], 49);
    assert.ok(Buffer.from(gif).includes(Buffer.from('NETSCAPE2.0')), 'missing infinite loop extension');
    assert.equal(gif[gif.length - 1], 0x3b);
});

test('MP4 table counts and GIF frame budgets fail closed on malformed or oversized inputs', async () => {
    const a = load();
    const fakeAvcC = Uint8Array.from([1, 0x4d, 0x40, 0x15, 0xff, 0xe1, 0, 4, 0x67, 0x4d, 0x40, 0x15, 1, 0, 2, 0x68, 0xee]);
    const muxed = a.buildMp4Mux({
        width: 16, height: 16, timescale: 100, avcC: fakeAvcC,
        videoChunks: [{ data: Uint8Array.from([0, 0, 0, 2, 0x65, 0x88]), durationTicks: 7, isKey: true }]
    });

    const badStsz = new Uint8Array(muxed);
    const stszType = Buffer.from(badStsz).indexOf('stsz');
    assert.ok(stszType >= 0);
    new DataView(badStsz.buffer).setUint32(stszType + 12, 0xffffffff, false);
    assert.throws(() => a.parseMp4Tracks(badStsz), /样本总数过多/);

    const badStco = new Uint8Array(muxed);
    const stcoType = Buffer.from(badStco).indexOf('stco');
    assert.ok(stcoType >= 0);
    new DataView(badStco.buffer).setUint32(stcoType + 8, 0xffffffff, false);
    assert.throws(() => a.parseMp4Tracks(badStco), /条目过多/);

    const badStsc = new Uint8Array(muxed);
    const stscType = Buffer.from(badStsc).indexOf('stsc');
    assert.ok(stscType >= 0);
    new DataView(badStsc.buffer).setUint32(stscType + 16, 0, false);
    assert.throws(() => a.parseMp4Tracks(badStsc), /stsc 条目无效/);

    assert.throws(() => a.parseMp4Tracks(muxed, { maxSamples: 0, maxVideoSamples: 0 }), /样本总数过多/);

    const nonSquareSar = new Uint8Array(muxed);
    const paspType = Buffer.from(nonSquareSar).indexOf('pasp');
    assert.ok(paspType >= 0);
    new DataView(nonSquareSar.buffer).setUint32(paspType + 4, 2, false);
    assert.equal(a.parseMp4Tracks(nonSquareSar).tracks[0].sarWidth, 2);

    const manyBoxes = new Uint8Array(100_001 * 8);
    const boxView = new DataView(manyBoxes.buffer);
    for (let i = 0; i < 100_001; i++) {
        boxView.setUint32(i * 8, 8, false);
        manyBoxes.set([0x66, 0x72, 0x65, 0x65], i * 8 + 4);
    }
    assert.throws(() => a.parseMp4Tracks(manyBoxes), /box 数量过多/);

    await assert.rejects(a.encodeAnimatedGif([new Uint8Array(4)], 65536, 16, [7]), /65535/);
    await assert.rejects(a.encodeAnimatedGif([new Uint8Array(4), new Uint8Array(4)], 5000, 5000, [7, 7]), /Mi 像素上限/);
});

test('presentation timing follows PTS deltas for VFR and B-frame reordering', () => {
    const a = load();
    const track = {
        duration: 40,
        samples: [
            { pts: 0, dts: 0, duration: 10 },
            { pts: 30, dts: 10, duration: 10 },
            { pts: 10, dts: 20, duration: 10 }
        ]
    };
    assert.deepEqual(
        Array.from(a.createPresentationSamples(track), sample => [sample.pts, sample.presentationDuration]),
        [[0, 10], [10, 20], [30, 10]]
    );
});

test('MP4 export preserves SAR/transforms and only rejects unsupported audio edit lists', () => {
    const a = load();
    const identity = [0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000];
    const rotation = [0, 0x10000, 0, 0, 0, 0x10000, 0, 0, 0];
    assert.doesNotThrow(() => a.assertSupportedVideoMetadata({ sarWidth: 1, sarHeight: 1, matrix: identity }));
    assert.throws(() => a.assertSupportedVideoMetadata({ sarWidth: 2, sarHeight: 1, matrix: identity }), /非 1:1/);
    assert.throws(() => a.assertSupportedVideoMetadata({ sarWidth: 1, sarHeight: 1, matrix: rotation }), /旋转/);
    assert.doesNotThrow(() => a.assertSupportedVideoMetadata(
        { sarWidth: 2, sarHeight: 1, matrix: rotation }, null, { allowTransform: true }
    ));
    assert.throws(() => a.assertSupportedVideoMetadata(
        { sarWidth: 1, sarHeight: 1, matrix: identity },
        { hasEditList: true }
    ), /priming/);

    const fakeAvcC = Uint8Array.from([1, 0x4d, 0x40, 0x15, 0xff, 0xe1, 0, 4, 0x67, 0x4d, 0x40, 0x15, 1, 0, 2, 0x68, 0xee]);
    const muxed = a.buildMp4Mux({
        width: 320, height: 338, timescale: 100, avcC: fakeAvcC,
        sarWidth: 2, sarHeight: 1, trackMatrix: rotation,
        videoChunks: [{ data: Uint8Array.from([0, 0, 0, 2, 0x65, 0x88]), durationTicks: 7, isKey: true }]
    });
    const track = a.parseMp4Tracks(muxed).tracks[0];
    assert.equal(track.sarWidth, 2);
    assert.equal(track.sarHeight, 1);
    assert.equal(track.tkhdWidth, 640);
    assert.equal(track.tkhdHeight, 338);
    assert.deepEqual(Array.from(track.matrix), rotation);

    // Without pasp, parseMp4Tracks recovers SAR from tkhd display dimensions
    const noPasp = new Uint8Array(muxed);
    const paspIdx = Buffer.from(noPasp).indexOf('pasp');
    assert.ok(paspIdx >= 0);
    noPasp.set([0x66, 0x72, 0x65, 0x65], paspIdx); // rename pasp -> free
    const noPaspTrack = a.parseMp4Tracks(noPasp).tracks[0];
    assert.equal(noPaspTrack.sarWidth, 2);
    assert.equal(noPaspTrack.sarHeight, 1);
});

test('metadata header uses ASCII percent-encoded update URLs and warns on legacy duplicate instance', async () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const vm = require('node:vm');
    const source = fs.readFileSync(path.join(__dirname, '..', '视频资源嗅探下载.user.js'), 'utf8');
    const a = load();
    const versionMatch = source.match(/^\/\/ @version\s+(\S+)/m);
    const updateMatch = source.match(/^\/\/ @updateURL\s+(\S+)/m);
    const downloadMatch = source.match(/^\/\/ @downloadURL\s+(\S+)/m);
    assert.equal(versionMatch?.[1], a.SCRIPT_VERSION);
    assert.ok(updateMatch && /^https:\/\/[\x21-\x7e]+$/.test(updateMatch[1]), 'updateURL must be pure ASCII');
    assert.ok(downloadMatch && /^https:\/\/[\x21-\x7e]+$/.test(downloadMatch[1]), 'downloadURL must be pure ASCII');
    assert.equal(updateMatch[1], downloadMatch[1]);
    assert.equal(decodeURI(updateMatch[1]), 'https://raw.githubusercontent.com/heyheyhey3131/video-resource-sniffer/main/视频资源嗅探下载.user.js');

    // Legacy instance (window.__video_resource_sniffer_v1__ = true) causes new version to log a clear warning
    const warnings = [];
    const ctx = {
        URL, AbortController, ArrayBuffer, Uint8Array, DataView, Blob, TextDecoder,
        setTimeout, clearTimeout,
        console: { debug() {}, warn: msg => warnings.push(String(msg)) },
        document: { title: 'dup' },
        location: new URL('https://page.test/'),
        navigator: { userAgent: 'Via' }
    };
    ctx.window = ctx.top = ctx.self = ctx;
    Object.defineProperty(ctx, '__video_resource_sniffer_v1__', { value: true });
    vm.runInNewContext(source, ctx, { filename: 'dup.user.js' });
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /旧版本/);
    assert.match(warnings[0], new RegExp(`v${a.SCRIPT_VERSION.replace(/\./g, '\\.')}`));

    // Canvas fallback in createCroppedVideoFrame scales crop coordinates to displayWidth/displayHeight
    const drawCalls = [];
    const fakeCtx = { drawImage: (...args) => drawCalls.push(args) };
    const fakeFrame = {
        format: 'RGBA',
        codedWidth: 320, codedHeight: 340,
        visibleRect: { x: 0, y: 0, width: 320, height: 340 },
        displayWidth: 640, displayHeight: 340,
        timestamp: 1000, duration: 66000
    };
    const aWithFrame = load({ VideoFrame: function MockVideoFrame(src, init) { this.src = src; this.init = init; } });
    const outFrame = await aWithFrame.createCroppedVideoFrame(fakeFrame, { x: 10, y: 2, w: 300, h: 338 }, 66000, {}, fakeCtx);
    assert.equal(drawCalls.length, 1);
    assert.deepEqual(drawCalls[0].slice(1), [20, 2, 600, 338, 0, 0, 300, 338]);
    assert.equal(outFrame.init.timestamp, 1000);
});

test('decodeVideoFramesPass drains frames concurrently during decode/flush without hardware pool deadlock', async () => {
    const POOL_LIMIT = 4;
    const TOTAL_SAMPLES = 24;
    let activeFrames = 0;
    let maxActiveFrames = 0;
    let closedDecoder = false;

    class PoolLimitedDecoder {
        constructor(init) {
            this._init = init;
            this.state = 'unconfigured';
            this.decodeQueueSize = 0;
            this._pending = [];
            this._listeners = new Set();
            this._flushResolvers = [];
        }
        static async isConfigSupported() { return { supported: true }; }
        addEventListener(type, fn) { if (type === 'dequeue') this._listeners.add(fn); }
        removeEventListener(type, fn) { if (type === 'dequeue') this._listeners.delete(fn); }
        configure() { this.state = 'configured'; }
        decode(chunk) {
            this.decodeQueueSize++;
            this._pending.push(chunk);
            this._pump();
        }
        _pump() {
            while (this._pending.length > 0 && activeFrames < POOL_LIMIT) {
                const chunk = this._pending.shift();
                this.decodeQueueSize--;
                for (const fn of this._listeners) fn();
                activeFrames++;
                maxActiveFrames = Math.max(maxActiveFrames, activeFrames);
                const frame = {
                    timestamp: chunk.timestamp,
                    closed: false,
                    close: () => {
                        if (frame.closed) return;
                        frame.closed = true;
                        activeFrames--;
                        setImmediate(() => this._pump());
                    }
                };
                setImmediate(() => this._init.output(frame));
            }
            if (this._pending.length === 0 && this._flushResolvers.length > 0) {
                const list = this._flushResolvers.splice(0);
                for (const r of list) r();
            }
        }
        flush() {
            return new Promise(resolve => {
                this._flushResolvers.push(resolve);
                setImmediate(() => this._pump());
            });
        }
        close() {
            this.state = 'closed';
            closedDecoder = true;
        }
    }

    const a = load({
        VideoDecoder: PoolLimitedDecoder,
        EncodedVideoChunk: function MockChunk(init) { Object.assign(this, init); }
    });
    const rawBytes = new Uint8Array(TOTAL_SAMPLES * 4);
    const track = {
        codec: 'avc1.4d401e', width: 64, height: 64, timescale: 100,
        description: new Uint8Array(8), rawBytes,
        samples: Array.from({ length: TOTAL_SAMPLES }, (_, i) => ({
            offset: i * 4, size: 4, pts: i * 4, dts: i * 4, duration: 4, isKey: i === 0
        }))
    };

    const seen = [];
    const count = await a.decodeVideoFramesPass(track, new AbortController().signal, async (_frame, idx) => {
        await wait(2);
        seen.push(idx);
    }, { stallTimeoutMs: 1000, passTimeoutMs: 5000 });
    assert.equal(count, TOTAL_SAMPLES);
    assert.equal(seen.length, TOTAL_SAMPLES);
    assert.ok(maxActiveFrames <= POOL_LIMIT, `exceeded surface pool: ${maxActiveFrames}`);
    assert.equal(activeFrames, 0, 'all VideoFrames must be closed');
    assert.equal(closedDecoder, true);
});

test('decodeVideoFramesPass bounds hung flush/isConfigSupported, supports immediate cancel, and handles copyTo fallback', async () => {
    let closedCount = 0;
    class HungFlushDecoder {
        constructor(init) { this._init = init; this.state = 'unconfigured'; this.decodeQueueSize = 0; }
        static async isConfigSupported() { return { supported: true }; }
        configure() { this.state = 'configured'; }
        decode() { this.decodeQueueSize++; }
        flush() { return new Promise(() => {}); }
        close() { this.state = 'closed'; closedCount++; }
    }
    const track = {
        codec: 'avc1.4d401e', width: 64, height: 64, timescale: 100,
        description: new Uint8Array(8), rawBytes: new Uint8Array(8),
        samples: [{ offset: 0, size: 4, pts: 0, dts: 0, duration: 4, isKey: true }]
    };

    const a = load({
        VideoDecoder: HungFlushDecoder,
        EncodedVideoChunk: function MockChunk(init) { Object.assign(this, init); }
    });

    // 1. Bounded stall timeout
    const t0 = Date.now();
    await assert.rejects(
        a.decodeVideoFramesPass(track, new AbortController().signal, async () => {}, {
            allowSoftwareRetry: false, stallTimeoutMs: 120, passTimeoutMs: 1000
        }),
        err => err.name === 'TimeoutError'
    );
    assert.ok(Date.now() - t0 < 800, 'stall timeout must be bounded');
    assert.equal(closedCount, 1);

    // 2. Immediate abort while stalled
    const ctrl = new AbortController();
    setTimeout(() => ctrl.abort(), 30);
    const t1 = Date.now();
    await assert.rejects(
        a.decodeVideoFramesPass(track, ctrl.signal, async () => {}, {
            allowSoftwareRetry: false, stallTimeoutMs: 5000, passTimeoutMs: 5000
        }),
        err => err.name === 'AbortError'
    );
    assert.ok(Date.now() - t1 < 500, 'abort must resolve immediately');
    assert.equal(closedCount, 2);

    // 3. Partial WebCodecs without isConfigSupported fails cleanly
    const partial = load({
        VideoDecoder: function Stub() {},
        EncodedVideoChunk: function MockChunk(init) { Object.assign(this, init); }
    });
    await assert.rejects(
        partial.decodeVideoFramesPass(track, new AbortController().signal, async () => {}),
        /不支持完整 WebCodecs/
    );

    // 4. scanVideoFrameLuma falls back to Canvas when frame.copyTo throws, and remembers failure
    let copyAttempts = 0;
    let drawCalls = 0;
    const rgba = new Uint8ClampedArray(16 * 16 * 4);
    rgba.fill(200);
    const fakeDoc = {
        title: 'fixture',
        createElement: () => ({
            width: 0, height: 0,
            getContext: () => ({
                drawImage: () => { drawCalls++; },
                getImageData: () => ({ data: rgba })
            })
        })
    };
    const b = load({ document: fakeDoc });
    const detector = b.createCropDetector(16, 16, 24, 2);
    const canvasState = { canvas: null, ctx: null, copyFailed: false };
    const badFrame = {
        format: 'NV12', codedWidth: 16, codedHeight: 16,
        visibleRect: { x: 0, y: 0, width: 16, height: 16 },
        allocationSize: () => 384,
        copyTo: async () => { copyAttempts++; throw new Error('GPU readback unsupported'); }
    };
    await b.scanVideoFrameLuma(badFrame, 16, 16, detector, canvasState, new AbortController().signal);
    await b.scanVideoFrameLuma(badFrame, 16, 16, detector, canvasState, new AbortController().signal);
    assert.equal(copyAttempts, 1, 'should not repeatedly fail copyTo after first fallback');
    assert.equal(drawCalls, 2);
    assert.deepEqual({ ...detector.finish() }, { x: 0, y: 0, w: 16, h: 16, cropped: false });
});
