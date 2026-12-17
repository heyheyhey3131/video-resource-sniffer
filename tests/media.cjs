// Public sample only. No profile, cookies, page dumps or signed URLs.
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { load } = require('./harness.cjs');

const dir = path.join(__dirname, '.local');
const page = 'https://x.com/naipowapepe/status/2133097063000805634';
const media = 'https://video.twimg.com/tweet_video/HZpIdxJakAEpOzg.mp4';
const sha256 = data => createHash('sha256').update(data).digest('hex');
const run = (cmd, args) => execFileSync(cmd, args, { maxBuffer: 16 << 20 });
const get = url => run('curl', ['-q', '-fsSL', '--max-time', '30', url]);

function measure(file) {
    const data = fs.readFileSync(file);
    const { streams, format } = JSON.parse(run('ffprobe', [
        '-v', 'error', '-show_streams', '-show_format', '-of', 'json', file
    ]));
    const { width: w, height: h } = streams[0];
    const y = run('ffmpeg', ['-v', 'error', '-i', file, '-vf', 'extractplanes=y',
        '-fps_mode', 'passthrough', '-f', 'rawvideo', '-']);
    const frames = y.length / (w * h);
    const columns = [0, w - 1].map(x => {
        let sum = 0, dark = 0, blackFrames = 0;
        for (let n = 0; n < frames; n++) {
            let count = 0;
            for (let r = 0; r < h; r++) {
                const v = y[(n * h + r) * w + x];
                sum += v;
                if (v <= 24) count++;
            }
            dark += count;
            if (count >= h * 0.98) blackFrames++;
        }
        return { x, mean: sum / frames / h, darkRatio: dark / frames / h, blackFrames };
    });
    const trace = spawnSync('ffmpeg', ['-hide_banner', '-i', file, '-map', '0:v',
        '-c', 'copy', '-bsf:v', 'trace_headers', '-frames:v', '1', '-f', 'null', '-'],
        { encoding: 'utf8' });
    assert.equal(trace.status, 0);
    const sps = Object.fromEntries([...trace.stderr.matchAll(/\b(pic_width_in_mbs_minus1|pic_height_in_map_units_minus1|frame_mbs_only_flag|frame_crop\w+|aspect_ratio_info_present_flag)\s+[01]+ = (\d+)/g)]
        .map(([, name, value]) => [name, Number(value)]));
    console.log(path.basename(file), data.length, sha256(data), { frames, columns, sps });
    return { streams, format, columns, frames, sps };
}

// The post has no HLS. Generate local fixtures by remuxing (not encoding) its MP4.
async function checkRemux(source) {
    const decodedHash = file => sha256(run('ffmpeg', ['-v', 'error', '-i', file, '-map', '0:v',
        '-fps_mode', 'passthrough', '-pix_fmt', 'yuv420p', '-f', 'rawvideo', '-']));
    const expected = decodedHash(source);
    for (const type of ['mpegts', 'fmp4']) {
        const folder = fs.mkdtempSync(path.join(dir, type + '-'));
        execFileSync('ffmpeg', ['-v', 'error', '-i', source, '-c', 'copy', '-f', 'hls',
            '-hls_segment_type', type, '-hls_time', '1', '-hls_playlist_type', 'vod', 'index.m3u8'], { cwd: folder });
        const api = load({ fetch: async url => new Response(fs.readFileSync(path.join(folder, path.basename(url)))) });
        const item = api.upsertResource({ url: 'https://fixture.test/index.m3u8' });
        await api.requestManifest(item);
        const plan = api.createHlsDownloadPlan(item);
        const chunks = [];
        await api.streamHlsParts(plan.parts, new AbortController().signal, b => chunks.push(Buffer.from(b)));
        const output = path.join(folder, `joined.${plan.extension}`);
        fs.writeFileSync(output, Buffer.concat(chunks));
        assert.equal(decodedHash(output), expected);
        console.log(type, plan.parts.length, 'parts; decoded YUV hash matches:', expected);
    }
}

if (require.main === module) {
    fs.mkdirSync(dir, { recursive: true });
    let raw;
    try { raw = get(page); } catch { console.warn('Page unavailable; checking known public CDN file only'); }
    if (raw && raw.includes('HZpIdxJakAEpOzg.mp4')) {
        const html = raw.toString().replace(/\\\//g, '/');
        console.log('HTML bytes', raw.length, 'MP4', html.includes(media), 'm3u8', html.includes('.m3u8'));
        const api = load();
        for (const match of raw.toString().matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)) {
            api.extractMediaUrls(match[1], page);
        }
        assert.equal(api.resources.get(media)?.kind, 'video', 'X HTML changed or access restricted');
        assert.ok(![...api.resources.values()].some(item => item.kind === 'hls'));
    } else if (raw) console.warn(`SKIP X page: expected MP4 absent (${raw.length} HTML bytes); probing CDN independently`);
    const file = path.join(dir, 'source.mp4');
    fs.writeFileSync(file, get(media));
    const result = measure(file);
    assert.equal(result.frames, 62);
    const v = result.streams[0];
    assert.deepEqual([v.codec_name, v.width, v.height, v.sample_aspect_ratio, v.display_aspect_ratio],
        ['h264', 258, 240, '1:1', '43:40']);
    assert.equal(result.sps.frame_crop_right_offset, 7);
    assert.equal(sha256(fs.readFileSync(file)), 'b5830ab543b62d331f845d24c95b217fa057f1a1cc99a96feccbdd730a21c6a4');
    assert.deepEqual(result.columns.map(c => c.blackFrames), [0, 0]);
    fs.writeFileSync(path.join(dir, 'probe.json'), JSON.stringify(result, null, 2));
    for (const other of process.argv.slice(2)) {
        const saved = measure(other);
        assert.deepEqual(saved.streams, result.streams);
        assert.deepEqual(saved.sps, result.sps);
        assert.equal(sha256(fs.readFileSync(other)), sha256(fs.readFileSync(file)));
    }
    checkRemux(file).catch(error => { console.error(error); process.exitCode = 1; });
}
module.exports = { dir, page, media, get, sha256 };
