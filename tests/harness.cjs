const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const { webcrypto } = require('node:crypto');

const filename = '视频资源嗅探下载.user.js';
const current = fs.readFileSync(path.join(__dirname, '..', filename), 'utf8');
function load(overrides = {}, baseline = false) {
    const source = baseline
        ? execFileSync('git', ['show', `7b29773:${filename}`], { encoding: 'utf8' })
        : current;
    const context = {
        URL, AbortController, ArrayBuffer, Uint8Array, DataView, Blob, TextDecoder, crypto: webcrypto,
        setTimeout, clearTimeout, console: { debug() {} }, document: { title: 'fixture' },
        location: new URL('https://page.test/watch'), navigator: { userAgent: 'Via' },
        fetch: async () => { throw Error('Unexpected network request'); }, ...overrides
    };
    context.window = context.top = context.self = context;
    const api = `return { resources, normalizeUrl, extractMediaUrls, upsertResource,
        parseHlsManifest, createHlsDownloadPlan, canDownloadHlsVideo, parseAesIv,
        unwrapImageSegment, requestManifest, clearAllResources, downloadHlsVideo,
        cancelHlsDownload, releasePreparedDownload, installFetchHook, installXhrHook,
        ${baseline ? '' : 'SCRIPT_VERSION, compareResources, requestMedia, streamHlsParts, safeReferrer, readResponseTextLimited, fitInputName, createFitExport, createTrimExport, computePlayerLayout, createUiStyles, isTwitterAnimatedGifUrl, canProcessMp4InBrowser, canExportGifInBrowser, processedOutputFilename, reducePositiveRatio, parseMp4Tracks, createPresentationSamples, assertSupportedVideoMetadata, createCropDetector, readFrameVisibleBox, scanVideoFrameLuma, decodeVideoFramesPass, createCroppedVideoFrame, buildMp4Mux, encodeAnimatedGif, trimMp4BufferInBrowser, decodeFramesViaVideoElement, convertMp4ToGifInBrowser, exportProcessedMedia,'}
    };`;
    const boot = '    installMessageBridge();';
    if (!source.includes(boot)) throw Error('Userscript bootstrap changed');
    const apiObject = vm.runInNewContext(source.replace(boot, api), context, { filename });
    return { ...apiObject, context };
}

function playlist(api, text, name = 'index.m3u8') {
    const item = api.upsertResource({ url: 'https://cdn.test/' + name });
    api.parseHlsManifest(item, '#EXTM3U\n' + text);
    return item;
}

module.exports = { load, playlist };
