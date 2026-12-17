const { performance } = require('node:perf_hooks');
const { load } = require('./harness.cjs');

const text = JSON.stringify(Array(16000).fill('https://example.test/assets/app.js?name=something'));
const list = '#EXTM3U\n' + Array.from({ length: 1000 }, (_, n) => `#EXTINF:1,\n${n}.ts`).join('\n') + '\n#EXT-X-ENDLIST';
const binary = new ArrayBuffer(2 ** 20);
new Uint8Array(binary).set(Buffer.from('moof'), 4);
function measure(name, runs, work) {
    work();
    const samples = [];
    for (let i = 0; i < 7; i++) {
        const start = performance.now();
        for (let j = 0; j < runs; j++) work();
        samples.push(performance.now() - start);
    }
    console.log(name, runs, 'median ms', samples.sort((a, b) => a - b)[3].toFixed(3));
}

for (const baseline of [true, false]) {
    const a = load({}, baseline);
    const item = a.upsertResource({ url: '/index.m3u8' });
    console.log(baseline ? '7b29773' : 'working tree', process.version, 'JSON bytes', text.length);
    measure('non-media JSON', 10, () => a.extractMediaUrls(text, 'https://page.test/'));
    measure('duplicate manifest', 20, () => a.parseHlsManifest(item, list));
    measure('non-image fMP4', 50, () => a.unwrapImageSegment(binary));
    measure('duplicate DOM resource', 3000, () => a.upsertResource({ url: '/sample.mp4', source: 'DOM/video' }));
}
