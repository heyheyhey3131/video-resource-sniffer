// ==UserScript==
// @name         视频资源嗅探与下载
// @namespace    https://github.com/heyheyhey3131/video-resource-sniffer
// @version      1.2.13
// @description  嗅探并下载视频，支持浏览器内直接去黑边导出 MP4 与 X GIF 动画导出（免外部命令，保留原件）、原比例/填充预览与旧版 WebView 兼容。支持 HLS/DASH/MP4、AES-128、图片伪装分片、Via 与外部下载器。
// @author       OpenCode
// @license      MIT
// @homepage     https://github.com/heyheyhey3131/video-resource-sniffer
// @supportURL   https://github.com/heyheyhey3131/video-resource-sniffer/issues
// @updateURL    https://raw.githubusercontent.com/heyheyhey3131/video-resource-sniffer/main/%E8%A7%86%E9%A2%91%E8%B5%84%E6%BA%90%E5%97%85%E6%8E%A2%E4%B8%8B%E8%BD%BD.user.js
// @downloadURL  https://raw.githubusercontent.com/heyheyhey3131/video-resource-sniffer/main/%E8%A7%86%E9%A2%91%E8%B5%84%E6%BA%90%E5%97%85%E6%8E%A2%E4%B8%8B%E8%BD%BD.user.js
// @match        http://*/*
// @match        https://*/*
// @run-at       document-start
// @grant        unsafeWindow
// @grant        GM_download
// @grant        GM_xmlhttpRequest
// @grant        GM_setClipboard
// @grant        GM_registerMenuCommand
// @grant        GM_getValue
// @grant        GM_setValue
// @connect      *
// ==/UserScript==
// @repo        https://github.com/heyheyhey3131/video-resource-sniffer  - 启用 Via「自动更新」后将按 updateURL 每日检查更新

(() => {
    'use strict';

    const SCRIPT_VERSION = '1.2.13';
    const INSTANCE_KEY = '__video_resource_sniffer_v1__';
    const MESSAGE_KEY = '__video_resource_sniffer_message_v1__';
    const MAX_RESOURCES = 250;
    const MAX_SCAN_BYTES = 2 * 1024 * 1024;
    const MAX_MANIFEST_BYTES = 4 * 1024 * 1024;
    const MAX_MEMORY_DOWNLOAD_BYTES = 512 * 1024 * 1024;
    const MAX_BROWSER_TRIM_BYTES = 64 * 1024 * 1024;
    const MAX_BROWSER_GIF_BYTES = 32 * 1024 * 1024;
    const MAX_BROWSER_GIF_FRAMES = 300;
    const MAX_BROWSER_GIF_PIXELS = 32 * 1024 * 1024;
    const MAX_BROWSER_GIF_OUTPUT_BYTES = 64 * 1024 * 1024;
    const MAX_BROWSER_MP4_OUTPUT_BYTES = 64 * 1024 * 1024;
    const WEBCODECS_CONFIG_TIMEOUT_MS = 3000;
    const WEBCODECS_STALL_TIMEOUT_MS = 4000;
    const WEBCODECS_COPY_TIMEOUT_MS = 3000;
    const WEBCODECS_PASS_TIMEOUT_MS = 25000;
    const MEDIA_EXPORT_FETCH_TIMEOUT_MS = 30000;
    const MAX_MP4_SAMPLES = 1_000_000;
    const MAX_MP4_BOXES = 100_000;
    const FAB_POSITION_KEY = 'videoResourceSnifferFabPosition';
    const IS_TOP_FRAME = window.top === window.self;

    const existingInstance = window[INSTANCE_KEY];
    if (existingInstance) {
        if (existingInstance === true || existingInstance.version !== SCRIPT_VERSION) {
            const activeLabel = typeof existingInstance === 'object' && existingInstance?.version
                ? `v${existingInstance.version}` : '旧版本（≤1.2.10）';
            console.warn(`[视频嗅探] 检测到页面已挂载 ${activeLabel}，当前 v${SCRIPT_VERSION} 已跳过重复运行；请在脚本管理器中停用或删除旧版本后刷新页面。`);
        }
        return;
    }
    Object.defineProperty(window, INSTANCE_KEY, { value: Object.freeze({ version: SCRIPT_VERSION }) });

    const resources = new Map();
    let scannedScripts = new WeakSet();
    let scanGeneration = 0;
    const nativeFetch = globalThis.fetch?.bind(globalThis);
    const seenPerformanceUrls = new Set();
    const knownHlsSegmentUrls = new Set();
    const manifestRequests = new Map();
    const hlsDownloadTasks = new Map();
    const mediaExportTasks = new Map();
    const hlsManifestCache = new Map();
    let cachedChars = 0;
    let ui = null;
    let renderTimer = 0;
    let announceTimer = 0;
    let unannouncedCount = 0;
    let blobMediaSeen = false;

    const MEDIA_EXTENSIONS = new Set([
        'mp4', 'webm', 'mov', 'm4v', 'mkv', 'avi', 'flv', 'ogv', '3gp', '3g2',
        'mpeg', 'mpg', 'vob', 'wmv', 'asf', 'm2ts', 'mts', 'mxf'
    ]);
    const AUDIO_EXTENSIONS = new Set([
        'mp3', 'm4a', 'aac', 'flac', 'wav', 'ogg', 'oga', 'opus', 'weba'
    ]);
    const IMAGE_EXTENSIONS = new Set([
        'jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg', 'avif'
    ]);
    const SEGMENT_EXTENSIONS = new Set(['ts', 'm4s', 'cmfv', 'cmfa', 'part', 'key']);

    const KIND_LABELS = {
        video: '视频',
        audio: '音频',
        hls: 'HLS',
        dash: 'DASH',
        image: '图片'
    };

    const DOM_SELECTOR = 'video,audio,source,script:not([src]),a[href],[data-src],[data-url],[data-video-url],'
        + 'meta[property^="og:video"],meta[property="og:audio"],meta[name="twitter:player:stream"],'
        + 'link[rel="preload"][as="video"],link[rel="preload"][as="audio"]';

    installMessageBridge();
    installNetworkHooks();
    installPerformanceObserver();
    installDomObserver();
    installMediaEventListeners();

    if (IS_TOP_FRAME) {
        whenDocumentReady(createUi);
        registerMenuCommands();
        window.addEventListener('pagehide', (event) => {
            if (!event.persisted) clearAllResources();
        });
    }

    function currentPageInfo() {
        return {
            pageUrl: location.href,
            pageTitle: document.title || location.hostname
        };
    }

    function installMessageBridge() {
        if (!IS_TOP_FRAME) return;

        window.addEventListener('message', (event) => {
            const data = event.data;
            if (!data || data.key !== MESSAGE_KEY || data.type !== 'resource') return;
            if (!data.resource || typeof data.resource.url !== 'string' || !event.isTrusted) return;
            try {
                if (!event.source || event.source === window || event.source.top !== window ||
                    event.origin === 'null' || new URL(data.resource.pageUrl).origin !== event.origin) return;
            } catch (_) { return; }

            upsertResource({
                ...data.resource,
                referrer: event.origin + '/',
                source: data.resource.source || 'iframe',
                fromFrame: true
            });
        });
    }

    function postResourceToTop(item) {
        const safeItem = {
            url: item.url,
            kind: item.kind,
            mime: item.mime,
            size: item.size,
            duration: item.duration,
            quality: item.quality,
            bandwidth: item.bandwidth,
            codecs: item.codecs,
            filename: item.filename,
            source: item.source,
            pageUrl: location.origin + '/',
            pageTitle: item.pageTitle,
            parentUrl: item.parentUrl,
            segmentCount: item.segmentCount,
            representationCount: item.representationCount,
            encrypted: item.encrypted,
            drm: item.drm,
            live: item.live,
            twitterGif: Boolean(item.twitterGif),
            hlsAesMethod: item.hlsAesMethod,
            hlsMediaSequence: item.hlsMediaSequence
        };

        try {
            const ancestors = location.ancestorOrigins;
            const topOrigin = ancestors?.[ancestors.length - 1];
            if (topOrigin === 'null') return;
            window.top.postMessage({ key: MESSAGE_KEY, type: 'resource', resource: safeItem }, topOrigin || '*');
        } catch (error) {
            console.debug('[视频嗅探] 无法向顶层页面发送资源', error);
        }
    }

    function normalizeUrl(value, baseUrl = location.href) {
        if (typeof value !== 'string' || value.length > 8192) return '';

        let text = value.trim();
        if (!text) return '';

        if (text.includes('&')) text = text.replace(/&amp;/gi, '&');
        if (text.includes('\\')) text = unescapeUrlText(text);

        if (/^https?%3a%2f%2f/i.test(text)) {
            try {
                text = decodeURIComponent(text);
            } catch (_) {
                // Keep the original value when percent-decoding is incomplete.
            }
        }

        try {
            const url = /^https?:\/\//i.test(text) ? new URL(text) : new URL(text, baseUrl);
            if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) return '';
            if (text.includes('#')) url.hash = '';
            return url.href;
        } catch (_) {
            return '';
        }
    }

    function unescapeUrlText(text) {
        return text.replace(/\\(?:u002f|\/)/gi, '/').replace(/\\u003a/gi, ':')
            .replace(/\\u0026/gi, '&').replace(/\\u003d/gi, '=');
    }

    function extensionFromUrl(url) {
        try {
            const parsed = new URL(url);
            const pathMatch = parsed.pathname.toLowerCase().match(/\.([a-z0-9]{2,6})$/);
            if (pathMatch) return pathMatch[1];

            for (const value of parsed.searchParams.values()) {
                const queryMatch = value.toLowerCase().match(/\.([a-z0-9]{2,6})(?:$|[?#])/);
                if (queryMatch) return queryMatch[1];
            }
        } catch (_) {
            // Invalid URLs have already been filtered by normalizeUrl.
        }
        return '';
    }

    function classifyResource(url, mime = '', kindHint = '', extension = extensionFromUrl(url)) {
        const safeHint = ['video', 'audio', 'hls', 'dash'].includes(kindHint) ? kindHint : '';
        const lowerMime = String(mime).split(';', 1)[0].trim().toLowerCase();

        if (extension === 'm3u8' || /\.m3u8(?:$|[?#])/i.test(url) || /mpegurl/i.test(lowerMime)) return 'hls';
        if (extension === 'mpd' || /\.mpd(?:$|[?#])/i.test(url) || lowerMime === 'application/dash+xml') return 'dash';
        // 图片伪装：如 preview_720p.mp4.jpg，扩展名为 jpg 但 URL 含 .mp4，需优先判为图片
        if (IMAGE_EXTENSIONS.has(extension)) return 'image';
        if (lowerMime.startsWith('image/')) return 'image';
        if (safeHint === 'hls' || safeHint === 'dash') return safeHint;
        if (lowerMime.startsWith('video/')) return 'video';
        if (lowerMime.startsWith('audio/')) return 'audio';
        if (MEDIA_EXTENSIONS.has(extension)) return 'video';
        if (AUDIO_EXTENSIONS.has(extension)) return 'audio';
        return safeHint;
    }

    function isDrmEndpoint(url) {
        try {
            const parsed = new URL(url);
            return /(?:^|[\/_?&.-])(widevine|playready|fairplay|drm|license|licence)(?:$|[\/_?&=.-])/i.test(
                `${parsed.hostname}${parsed.pathname}${parsed.search}`
            );
        } catch (_) {
            return false;
        }
    }

    function isTwitterAnimatedGifUrl(url) {
        try {
            const parsed = new URL(url);
            return parsed.hostname.toLowerCase() === 'video.twimg.com'
                && /^\/tweet_video\/[^/?#]+\.mp4$/i.test(parsed.pathname);
        } catch (_) {
            return false;
        }
    }

    function removeResource(item) {
        if (resources.get(item.url) !== item) return;
        manifestRequests.get(item.url)?.controller.abort();
        manifestRequests.delete(item.url);
        hlsDownloadTasks.get(item.url)?.abort();
        hlsDownloadTasks.delete(item.url);
        mediaExportTasks.get(item.url)?.abort();
        mediaExportTasks.delete(item.url);
        releasePreparedDownload(item);
        releasePreparedProcessedDownload(item);
        resources.delete(item.url);
        const parent = resources.get(item.parentUrl);
        if (parent) parent.childrenRemoved = true;
    }

    function rememberHlsSegment(value, baseUrl) {
        const url = normalizeUrl(value, baseUrl);
        if (!url) return;
        if (knownHlsSegmentUrls.has(url)) return;
        if (knownHlsSegmentUrls.size >= 10000) knownHlsSegmentUrls.delete(knownHlsSegmentUrls.values().next().value);
        knownHlsSegmentUrls.add(url);
        if (resources.has(url)) removeResource(resources.get(url));
    }

    function upsertResource(raw) {
        const url = normalizeUrl(raw.url, raw.baseUrl || raw.pageUrl || location.href);
        if (!url || knownHlsSegmentUrls.has(url)) return null;
        const extension = extensionFromUrl(url);
        const kind = classifyResource(url, raw.mime, raw.kind, extension);
        if (!kind || (SEGMENT_EXTENSIONS.has(extension) && kind !== 'hls' && kind !== 'dash')) return null;
        const key = url;
        const existing = resources.get(key);
        if (existing && !raw.fromFrame && raw.source?.startsWith('DOM/') &&
            existing.sources.has(raw.source) && kind === existing.kind && !raw.mime &&
            !(raw.duration > existing.duration)) return existing;
        const pageUrl = raw.pageUrl ? normalizeUrl(raw.pageUrl) || location.href : location.href;
        if (!existing && isDrmEndpoint(url)) return null;
        const now = Date.now();
        const source = cleanShortText(raw.source || '网页', 40);
        const next = existing || {
            id: createResourceId(url),
            url,
            kind,
            mime: '',
            size: 0,
            duration: 0,
            quality: '',
            bandwidth: 0,
            codecs: '',
            filename: '',
            source,
            sources: new Set(),
            pageUrl,
            pageTitle: cleanShortText(raw.pageTitle || document.title || location.hostname, 160),
            referrer: normalizeUrl(raw.referrer || pageUrl, pageUrl) || pageUrl,
            parentUrl: '',
            segmentCount: 0,
            representationCount: 0,
            encrypted: false,
            drm: false,
            live: false,
            twitterGif: isTwitterAnimatedGifUrl(url),
            manifestText: '',
            hlsAesKeyUri: '',
            hlsAesMethod: '',
            hlsMediaSequence: 0,
            probeState: '',
            probeError: '',
            downloadState: '',
            downloadProgress: 0,
            downloadBytes: 0,
            mediaSize: 0,
            downloadMessage: '',
            readyDownloadUrl: '',
            readyDownloadName: '',
            readyDownloadBlob: null,
            processState: '',
            readyProcessedUrl: '',
            readyProcessedName: '',
            readyProcessedBlob: null,
            discoveredAt: now,
            updatedAt: now
        };

        let changed = !existing;
        changed = assignIfUseful(next, 'kind', kind) || changed;
        changed = assignIfUseful(next, 'mime', normalizeMime(raw.mime)) || changed;
        changed = assignNumberIfLarger(next, 'size', raw.size) || changed;
        changed = assignNumberIfLarger(next, 'duration', raw.duration) || changed;
        changed = assignIfUseful(next, 'quality', cleanShortText(raw.quality, 40)) || changed;
        changed = assignNumberIfLarger(next, 'bandwidth', raw.bandwidth) || changed;
        changed = assignIfUseful(next, 'codecs', cleanShortText(raw.codecs, 120)) || changed;
        changed = assignIfUseful(next, 'filename', sanitizeFilename(raw.filename || '', '')) || changed;
        changed = assignIfUseful(next, 'parentUrl', normalizeUrl(raw.parentUrl, pageUrl)) || changed;
        changed = assignNumberIfLarger(next, 'segmentCount', raw.segmentCount) || changed;
        changed = assignNumberIfLarger(next, 'representationCount', raw.representationCount) || changed;

        if (raw.pageTitle && !next.pageTitle) {
            next.pageTitle = cleanShortText(raw.pageTitle, 160);
            changed = true;
        }
        if (raw.encrypted && !next.encrypted) {
            next.encrypted = true;
            changed = true;
        }
        if (raw.drm && !next.drm) {
            next.drm = true;
            changed = true;
        }
        if (raw.live && !next.live) {
            next.live = true;
            changed = true;
        }
        if ((raw.twitterGif || isTwitterAnimatedGifUrl(url)) && !next.twitterGif) {
            next.twitterGif = true;
            changed = true;
        }
        if (raw.hlsAesMethod && !next.hlsAesMethod) {
            next.hlsAesMethod = raw.hlsAesMethod;
            changed = true;
        }
        if (Number.isFinite(Number(raw.hlsMediaSequence)) && Number(raw.hlsMediaSequence) >= 0 && !next.hlsMediaSequence) {
            next.hlsMediaSequence = Number(raw.hlsMediaSequence);
            changed = true;
        }

        if (source && next.sources.size < 32 && !next.sources.has(source)) {
            next.sources.add(source);
            next.source = [...next.sources].join('、');
            changed = true;
        }

        next.updatedAt = now;

        if (!existing && resources.size >= MAX_RESOURCES) {
            let oldest;
            for (const entry of resources.values()) {
                if (entry.downloadState || entry.processState || entry.readyDownloadUrl || entry.readyProcessedUrl || manifestRequests.has(entry.url)) continue;
                if (!oldest) oldest = entry;
                if (entry.kind === 'image') { oldest = entry; break; }
            }
            if (!oldest || (kind === 'image' && oldest.kind !== 'image')) return null;
            removeResource(oldest);
        }
        resources.set(key, next);

        if (!IS_TOP_FRAME && changed) postResourceToTop(next);
        if (IS_TOP_FRAME && changed) scheduleRender(!existing);

        if (!existing && kind === 'hls') {
            const cached = hlsManifestCache.get(url);
            if (cached && now < cached.expires && cached.page === location.href) {
                parseHlsManifest(next, cached.text, cached.baseUrl, cached.expires);
            } else if (cached) evictManifest(url);
        }

        return next;
    }

    function assignIfUseful(target, key, value) {
        if (!value || target[key] === value) return false;
        target[key] = value;
        return true;
    }

    function assignNumberIfLarger(target, key, value) {
        const number = Number(value);
        if (!Number.isFinite(number) || number <= 0 || number <= Number(target[key] || 0)) return false;
        target[key] = number;
        return true;
    }

    function normalizeMime(value) {
        return typeof value === 'string' ? value.split(';', 1)[0].trim().toLowerCase() : '';
    }

    function cleanShortText(value, maxLength) {
        return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, maxLength) : '';
    }

    function createResourceId(url) {
        let hash = 2166136261;
        for (let index = 0; index < url.length; index += 1) {
            hash ^= url.charCodeAt(index);
            hash = Math.imul(hash, 16777619);
        }
        return `vrd-${(hash >>> 0).toString(36)}`;
    }

    function inspectBody(details, item, body) {
        if (!body || (item && resources.get(item.url) !== item)) return;
        const kind = body.trimStart().startsWith('#EXTM3U') ? 'hls'
            : /<MPD[\s>]/i.test(body.slice(0, 4096)) ? 'dash' : '';
        if (kind) {
            parseManifestText(item || upsertResource({ ...details, kind }), body);
        } else if (shouldScanTextBody(details.mime, details.url)) {
            extractMediaUrls(body, item?.url || normalizeUrl(details.url) || location.href,
                { source: `${details.source}内链接`, referrer: details.referrer });
        }
    }

    function shouldScanTextBody(mime, url) {
        const normalized = normalizeMime(mime);
        return /(?:json|javascript|text\/|xml)/i.test(normalized) || /\.(?:json|js)(?:$|[?#])/i.test(url);
    }

    function extractMediaUrls(text, baseUrl, meta = {}) {
        if (typeof text !== 'string' || !text) return;

        text = text.slice(0, MAX_SCAN_BYTES);
        if (!/\.(?:m3u8|mpd|mp4|webm|mov|m4v|mkv|avi|flv|ogv|3gp|3g2|mpeg|mpg|vob|wmv|asf|m2ts|mts|mxf|m4a|mp3|aac|flac|wav|ogg|oga|opus|weba|jpg|jpeg|png|gif|webp|bmp|svg|avif)|%2e/i.test(text)) return;
        const normalized = text.includes('\\') ? unescapeUrlText(text) : text;
        const found = new Set();

        collectMatches(normalized, /https?:\/\/[^\s"'<>\\\[\]{}]+/gi, found, (match) => match[0]);
        collectMatches(normalized, /(?:"|')((?:\/\/|\/|\.\.\/|\.\/)[^"'\s]{1,2048}\.(?:m3u8|mpd|mp4|webm|mov|m4v|mkv|avi|flv|ogv|m4a|mp3|aac)(?:\?[^"']*)?)(?:"|')/gi, found, (match) => match[1]);
        if (normalized.includes('%')) {
            collectMatches(normalized, /https?%3a%2f%2f[^\s"'<>]+/gi, found, match => match[0]);
        }

        let count = 0;
        for (const candidate of found) {
            if (count >= 100) break;
            if (candidate.length > 8192) continue;
            const item = upsertResource({ ...meta, url: candidate.replace(/[),;]+$/, ''), baseUrl });
            if (item) count += 1;
        }
    }

    function collectMatches(text, pattern, target, mapper) {
        let match;
        while (target.size < 500 && (match = pattern.exec(text))) {
            const value = mapper(match);
            if (value && value.length <= 8192) target.add(value);
        }
    }

    function installNetworkHooks() {
        const pageWindow = typeof unsafeWindow === 'object' ? unsafeWindow : window;
        installFetchHook(pageWindow);
        installXhrHook(pageWindow);
    }

    function installFetchHook(pageWindow) {
        try {
            const originalFetch = pageWindow.fetch;
            if (typeof originalFetch !== 'function' || originalFetch[INSTANCE_KEY]) return;

            function wrappedFetch(input, init) {
                const requestedUrl = typeof input === 'string' || input instanceof URL
                    ? String(input)
                    : input && typeof input.url === 'string' ? input.url : '';
                const requestReferrer = init && init.referrer
                    ? String(init.referrer)
                    : input && typeof input.referrer === 'string' ? input.referrer : location.href;
                const result = Reflect.apply(originalFetch, this, arguments);

                const generation = scanGeneration;
                result.then((response) => {
                    if (generation === scanGeneration) inspectFetchResponse(response, requestedUrl, requestReferrer);
                }, () => {});
                return result;
            }

            Object.defineProperty(wrappedFetch, INSTANCE_KEY, { value: true });
            try {
                Object.defineProperty(wrappedFetch, 'name', { value: 'fetch' });
                Object.defineProperty(wrappedFetch, 'toString', { value: originalFetch.toString.bind(originalFetch) });
            } catch (_) {
                // Function metadata is cosmetic and may be non-configurable.
            }
            pageWindow.fetch = wrappedFetch;
        } catch (error) {
            console.debug('[视频嗅探] Fetch 监听安装失败', error);
        }
    }

    function inspectFetchResponse(response, requestedUrl, requestReferrer) {
        try {
            if (!response || response.status >= 400) return;
            const url = response.url || requestedUrl;
            const mime = response.headers && response.headers.get ? response.headers.get('content-type') || '' : '';
            const length = response.headers && response.headers.get ? Number(response.headers.get('content-length')) || 0 : 0;
            const contentDisposition = response.headers && response.headers.get ? response.headers.get('content-disposition') || '' : '';
            if (knownHlsSegmentUrls.has(url)) return;
            const details = { url, mime, size: length, source: 'Fetch', referrer: requestReferrer,
                filename: filenameFromContentDisposition(contentDisposition) };
            const item = upsertResource(details);
            const manifest = item?.kind === 'hls' || item?.kind === 'dash';
            const limit = manifest ? MAX_MANIFEST_BYTES : MAX_SCAN_BYTES;
            if (length > limit || (!manifest && !shouldScanTextBody(mime, url))) return;
            const generation = scanGeneration;
            readResponseTextLimited(response.clone(), limit).then((body) => {
                if (generation === scanGeneration) inspectBody(details, item, body);
            }).catch(() => {});
        } catch (_) {
            // Opaque and cross-realm Response objects may deny access to fields.
        }
    }

    function textDecoder(mime) {
        const charset = /;\s*charset\s*=\s*["']?([^;"'\s]+)/i.exec(mime)?.[1];
        try { return new TextDecoder(charset || 'utf-8'); } catch (_) { return new TextDecoder(); }
    }

    async function readResponseTextLimited(clone, limit) {
        const decoder = textDecoder(clone.headers.get('content-type'));
        if (!clone.body || typeof clone.body.getReader !== 'function') {
            const data = await clone.arrayBuffer();
            if (data.byteLength > limit) throw new Error('响应过大');
            return decoder.decode(data);
        }

        const reader = clone.body.getReader();
        let total = 0;
        let output = '';

        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            total += value.byteLength;
            if (total > limit) {
                // Cancellation of one tee branch may wait for the page's reader.
                reader.cancel().catch(() => {});
                throw new Error('响应过大');
            }
            output += decoder.decode(value, { stream: true });
        }
        output += decoder.decode();
        return output;
    }

    function installXhrHook(pageWindow) {
        try {
            const Xhr = pageWindow.XMLHttpRequest;
            if (!Xhr || !Xhr.prototype || Xhr.prototype[INSTANCE_KEY]) return;

            const originalOpen = Xhr.prototype.open;
            const originalSend = Xhr.prototype.send;
            const urlKey = Symbol('videoSnifferUrl');
            const listeningKey = Symbol('videoSnifferListening');
            const listenerKey = Symbol('videoSnifferReadyStateListener');
            const generationKey = Symbol('videoSnifferGeneration');

            Xhr.prototype.open = function wrappedOpen(method, url) {
                try {
                    if (this[listenerKey]) {
                        if (this.readyState === 4 && this[generationKey] === scanGeneration) inspectXhr(this, this[urlKey]);
                        this.removeEventListener('readystatechange', this[listenerKey], true);
                        this[listenerKey] = null;
                        this[listeningKey] = false;
                    }
                    this[urlKey] = String(url || '');
                } catch (_) {
                    // Some host objects reject expandos.
                }
                return Reflect.apply(originalOpen, this, arguments);
            };

            Xhr.prototype.send = function wrappedSend() {
                if (!this[listeningKey]) {
                    this[listeningKey] = true;
                    this[generationKey] = scanGeneration;
                    const inspectAtDone = () => {
                        if (this.readyState !== 4) return;
                        this.removeEventListener('readystatechange', inspectAtDone, true);
                        this[listenerKey] = null;
                        this[listeningKey] = false;
                        if (this[generationKey] === scanGeneration) inspectXhr(this, this[urlKey]);
                    };
                    this[listenerKey] = inspectAtDone;
                    this.addEventListener('readystatechange', inspectAtDone, true);
                }
                try {
                    return Reflect.apply(originalSend, this, arguments);
                } catch (error) {
                    if (this[listenerKey]) this.removeEventListener('readystatechange', this[listenerKey], true);
                    this[listenerKey] = null;
                    this[listeningKey] = false;
                    throw error;
                }
            };

            Object.defineProperty(Xhr.prototype, INSTANCE_KEY, { value: true });
        } catch (error) {
            console.debug('[视频嗅探] XHR 监听安装失败', error);
        }
    }

    function inspectXhr(xhr, requestedUrl) {
        try {
            if (!xhr.status || xhr.status >= 400) return;
            const url = xhr.responseURL || requestedUrl;
            if (knownHlsSegmentUrls.has(url)) return;
            const mime = xhr.getResponseHeader('content-type') || '';
            const size = Number(xhr.getResponseHeader('content-length')) || 0;
            const contentDisposition = xhr.getResponseHeader('content-disposition') || '';
            const details = { url, mime, size, source: 'XHR', referrer: location.href,
                filename: filenameFromContentDisposition(contentDisposition) };
            const item = upsertResource(details);
            const manifest = item?.kind === 'hls' || item?.kind === 'dash';
            const limit = manifest ? MAX_MANIFEST_BYTES : MAX_SCAN_BYTES;
            let body = '';

            if (size <= limit && (manifest || shouldScanTextBody(mime, url))) {
                if (xhr.responseType === '' || xhr.responseType === 'text') {
                    body = xhr.responseText;
                } else if (xhr.responseType === 'arraybuffer' && xhr.response?.byteLength <= limit) {
                    body = textDecoder(mime).decode(xhr.response);
                }
            }

            if (body && body.length <= limit) inspectBody(details, item, body);
        } catch (error) {
            console.debug('[视频嗅探] XHR 响应检查失败', error);
        }
    }

    function inspectEntry(entry) {
        const url = entry.name;
        if (!url || url.length > 8192 || seenPerformanceUrls.has(url) || knownHlsSegmentUrls.has(url)) return;
        if (seenPerformanceUrls.size >= 4096) seenPerformanceUrls.delete(seenPerformanceUrls.values().next().value);
        seenPerformanceUrls.add(url);
        const kind = ['video', 'audio'].includes(entry.initiatorType) ? entry.initiatorType : '';
        if (!kind && !/\.[a-z0-9]{2,6}(?:[?#&%]|$)|%2e/i.test(url)) return;
        upsertResource({ url, kind, size: entry.encodedBodySize || entry.transferSize,
            source: `Performance/${entry.initiatorType || 'resource'}` });
    }

    function scanPerformance() {
        performance.getEntriesByType?.('resource').forEach(inspectEntry);
    }

    function installPerformanceObserver() {
        try {
            const observer = new PerformanceObserver(list => list.getEntries().forEach(inspectEntry));
            try { observer.observe({ type: 'resource', buffered: true }); }
            catch (_) {
                observer.observe({ entryTypes: ['resource'] });
                scanPerformance();
            }
        } catch (_) {
            scanPerformance();
            window.setInterval(() => { if (!document.hidden) scanPerformance(); }, 4000);
        }
    }

    function scanElement(element) {
        if (element instanceof HTMLMediaElement) scanMediaElement(element);
        else if (element instanceof HTMLScriptElement) scanInlineScript(element);
        else if (element.tagName === 'SOURCE') {
            const parent = element.closest('video,audio');
            registerDomUrl(element.src || element.getAttribute('src'), element.type, 'DOM/source',
                parent ? parent.tagName.toLowerCase() : '', parent?.duration);
        } else scanLinkLikeElement(element);
    }

    function scanDocument() {
        document.querySelectorAll(DOM_SELECTOR).forEach(scanElement);
    }

    function installDomObserver() {
        const start = () => {
            scanDocument();
            const observer = new MutationObserver((mutations) => {
                const roots = new Set();
                const targets = new Set();
                for (const mutation of mutations) {
                    if (mutation.type === 'attributes') targets.add(mutation.target);
                    if (mutation.target instanceof HTMLScriptElement) {
                        scannedScripts.delete(mutation.target);
                        targets.add(mutation.target);
                    }
                    for (const node of mutation.addedNodes) {
                        if (node.nodeType === Node.ELEMENT_NODE) roots.add(node);
                    }
                }
                for (const root of roots) {
                    let parent = root.parentElement;
                    while (parent && !roots.has(parent)) parent = parent.parentElement;
                    if (parent) continue;
                    targets.add(root);
                    if (root.childElementCount) root.querySelectorAll(DOM_SELECTOR).forEach(node => targets.add(node));
                }
                for (const target of targets) {
                    if (target.matches(DOM_SELECTOR)) scanElement(target);
                }
            });
            observer.observe(document.documentElement, {
                childList: true,
                subtree: true,
                attributes: true,
                attributeFilter: ['src', 'href', 'content', 'data-src', 'data-url', 'data-video-url']
            });

        };

        if (document.documentElement) {
            start();
        } else {
            const bootstrap = new MutationObserver(() => {
                if (!document.documentElement) return;
                bootstrap.disconnect();
                start();
            });
            bootstrap.observe(document, { childList: true });
        }
    }

    function installMediaEventListeners() {
        for (const eventName of ['loadedmetadata', 'loadeddata', 'durationchange', 'play']) {
            document.addEventListener(eventName, (event) => {
                if (event.target instanceof HTMLMediaElement) scanMediaElement(event.target);
            }, true);
        }
    }

    function scanMediaElement(media) {
        if (!(media instanceof HTMLMediaElement)) return;
        const kindHint = media instanceof HTMLAudioElement ? 'audio' : 'video';
        const urls = new Set([media.currentSrc, media.src || media.getAttribute('src')]);

        for (const value of urls) {
            if (typeof value === 'string' && value.startsWith('blob:')) {
                if (!blobMediaSeen && IS_TOP_FRAME) scheduleRender(false);
                blobMediaSeen = true;
                continue;
            }
            registerDomUrl(value, '', `DOM/${media.tagName.toLowerCase()}`, kindHint, media.duration);
        }

    }

    function scanLinkLikeElement(element) {
        if (!(element instanceof Element)) return;
        const value = element.getAttribute('content')
            || element.getAttribute('href')
            || element.getAttribute('data-video-url')
            || element.getAttribute('data-src')
            || element.getAttribute('data-url');
        const mime = element.getAttribute('type') || '';
        registerDomUrl(value, mime, `DOM/${element.tagName.toLowerCase()}`);
    }

    function registerDomUrl(value, mime, source, kindHint = '', duration = 0) {
        if (!value) return;
        upsertResource({
            url: value,
            baseUrl: document.baseURI,
            mime,
            kind: kindHint,
            duration: Number.isFinite(duration) ? duration : 0,
            source
        });
    }

    function scanInlineScript(script) {
        if (!(script instanceof HTMLScriptElement) || scannedScripts.has(script)) return;
        scannedScripts.add(script);
        const text = script.textContent || '';
        if (!text || text.length > MAX_SCAN_BYTES) return;
        extractMediaUrls(text, location.href, {
            source: script.type === 'application/ld+json' ? 'JSON-LD' : '内联配置',
            referrer: location.href,
            ...currentPageInfo()
        });
    }

    function parseManifestText(item, text, baseUrl = item?.url) {
        if (!item || typeof text !== 'string' || text.length > MAX_MANIFEST_BYTES) return;
        if (text.trimStart().startsWith('#EXTM3U')) {
            parseHlsManifest(item, text, baseUrl);
        } else if (/<MPD[\s>]/i.test(text.slice(0, 4096))) {
            parseDashManifest(item, text, baseUrl);
        }
    }

    function evictManifest(url) {
        cachedChars -= hlsManifestCache.get(url)?.text.length || 0;
        hlsManifestCache.delete(url);
    }

    function parseHlsManifest(item, text, baseUrl = item.url, expires = Date.now() + 120000) {
        if (item.manifestText === text && item.manifestBase === baseUrl && !item.childrenRemoved) return;
        if (text.length > MAX_MANIFEST_BYTES || !text.trimStart().startsWith('#EXTM3U')) return;
        item.kind = 'hls';
        item.mime = item.mime || 'application/vnd.apple.mpegurl';
        item.manifestText = text;
        item.manifestBase = baseUrl;
        item.childrenRemoved = false;

        const lines = text.split(/\r?\n/).map((line) => line.trim());
        let segmentCount = 0;
        let duration = 0;
        let encrypted = false;
        let drm = /^#EXT-X-SESSION-KEY:(?!METHOD=NONE).*(?:SAMPLE-AES|KEYFORMAT="(?!identity"))/im.test(text);
        let hasEndList = false;
        let isVod = false;
        let expectingSegmentUri = false;
        let mediaSequence = 0;
        let currentKeyUri = '';
        let currentKeyMethod = '';

        for (let index = 0; index < lines.length; index += 1) {
            const line = lines[index];
            if (!line) continue;

            if (line.startsWith('#EXT-X-STREAM-INF:')) {
                const attributes = parseAttributeList(line);
                const child = nextUriLine(lines, index + 1);
                if (child) {
                    upsertResource({
                        url: child,
                        baseUrl,
                        kind: 'hls',
                        drm,
                        mime: 'application/vnd.apple.mpegurl',
                        quality: qualityFromAttributes(attributes),
                        bandwidth: Number(attributes.BANDWIDTH || attributes['AVERAGE-BANDWIDTH']) || 0,
                        codecs: stripQuotes(attributes.CODECS || ''),
                        source: 'HLS 变体',
                        pageUrl: item.pageUrl,
                        pageTitle: item.pageTitle,
                        referrer: item.referrer,
                        parentUrl: item.url
                    });
                }
                continue;
            }

            if (line.startsWith('#EXT-X-I-FRAME-STREAM-INF:') || line.startsWith('#EXT-X-MEDIA:')) {
                const attributes = parseAttributeList(line);
                const uri = stripQuotes(attributes.URI || '');
                if (uri && (line.includes('TYPE=AUDIO') || line.startsWith('#EXT-X-I-FRAME'))) {
                    upsertResource({
                        url: uri,
                        baseUrl,
                        kind: 'hls',
                        drm,
                        mime: 'application/vnd.apple.mpegurl',
                        quality: line.includes('TYPE=AUDIO') ? cleanShortText(stripQuotes(attributes.NAME || attributes.LANGUAGE || '音轨'), 40) : qualityFromAttributes(attributes),
                        bandwidth: Number(attributes.BANDWIDTH) || 0,
                        source: line.includes('TYPE=AUDIO') ? 'HLS 音轨' : 'HLS I-Frame',
                        pageUrl: item.pageUrl,
                        pageTitle: item.pageTitle,
                        referrer: item.referrer,
                        parentUrl: item.url
                    });
                }
                continue;
            }

            if (line.startsWith('#EXTINF:')) {
                segmentCount += 1;
                expectingSegmentUri = true;
                const seconds = Number.parseFloat(line.slice(8).split(',', 1)[0]);
                if (Number.isFinite(seconds)) duration += seconds;
                continue;
            }

            if (line.startsWith('#EXT-X-MAP:')) {
                const attributes = parseAttributeList(line);
                rememberHlsSegment(stripQuotes(attributes.URI || ''), baseUrl);
                continue;
            }

            if (line.startsWith('#EXT-X-KEY:') || line.startsWith('#EXT-X-SESSION-KEY:')) {
                const attributes = parseAttributeList(line);
                const method = String(attributes.METHOD || '').toUpperCase();
                const keyFormat = stripQuotes(attributes.KEYFORMAT || '').toLowerCase();
                const keyEncrypted = Boolean(method && method !== 'NONE');
                encrypted = encrypted || keyEncrypted;
                drm = drm || (keyEncrypted && (method !== 'AES-128' || (keyFormat && keyFormat !== 'identity')));
                if (method === 'AES-128') {
                    currentKeyUri = stripQuotes(attributes.URI || '');
                    currentKeyMethod = method;
                }
                continue;
            }

            if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
                const seq = Number.parseInt(line.slice(line.indexOf(':') + 1).trim(), 10);
                if (Number.isFinite(seq)) mediaSequence = seq;
                continue;
            }

            if (line.startsWith('#EXT-X-PLAYLIST-TYPE:')) {
                const type = line.slice(line.indexOf(':') + 1).trim().toUpperCase();
                if (type === 'VOD') isVod = true;
                continue;
            }

            if (line === '#EXT-X-ENDLIST') hasEndList = true;
            if (!line.startsWith('#') && expectingSegmentUri) {
                rememberHlsSegment(line, baseUrl);
                expectingSegmentUri = false;
            }
        }

        item.segmentCount = segmentCount;
        item.duration = duration;
        item.encrypted = encrypted;
        item.drm = Boolean(item.drm || drm);
        item.live = segmentCount > 0 && !hasEndList && !isVod;
        item.hlsAesMethod = currentKeyMethod;
        item.hlsAesKeyUri = normalizeUrl(currentKeyUri, baseUrl);
        item.hlsMediaSequence = mediaSequence;
        evictManifest(item.url);
        if (segmentCount && !item.live && !item.drm) {
            hlsManifestCache.set(item.url, { text, baseUrl, expires, page: location.href });
            cachedChars += text.length;
            while (hlsManifestCache.size > 50 || cachedChars > 8 * 1024 * 1024) {
                evictManifest(hlsManifestCache.keys().next().value);
            }
        }
        item.updatedAt = Date.now();

        if (!IS_TOP_FRAME) postResourceToTop(item);
        if (IS_TOP_FRAME) scheduleRender(false);
    }

    function parseAttributeList(line) {
        const attributes = {};
        const colon = line.indexOf(':');
        const input = colon >= 0 ? line.slice(colon + 1) : line;
        const pattern = /(?:^|,)\s*([A-Z0-9-]+)=("[^"]*"|[^,]*)/gi;
        let match;
        while ((match = pattern.exec(input))) attributes[match[1].toUpperCase()] = match[2].trim();
        return attributes;
    }

    function nextUriLine(lines, startIndex) {
        for (let index = startIndex; index < lines.length; index += 1) {
            if (!lines[index]) continue;
            if (!lines[index].startsWith('#')) return lines[index];
            if (lines[index].startsWith('#EXT-X-STREAM-INF:')) return '';
        }
        return '';
    }

    function stripQuotes(value) {
        return String(value || '').replace(/^"|"$/g, '');
    }

    function qualityFromAttributes(attributes) {
        const resolution = stripQuotes(attributes.RESOLUTION || '');
        const match = resolution.match(/(\d+)x(\d+)/i);
        if (match) return `${match[1]}x${match[2]}`;
        const name = stripQuotes(attributes.NAME || '');
        return cleanShortText(name, 40);
    }

    function canDownloadHlsVideo(item) {
        if (item.kind !== 'hls' || !item.manifestText || item.segmentCount <= 0 || item.live || item.drm) return false;
        if (!item.encrypted) return true;
        // AES-128 可通过浏览器 WebCrypto 解密，允许下载
        return item.hlsAesMethod === 'AES-128' && Boolean(item.hlsAesKeyUri);
    }

    function createHlsDownloadPlan(item) {
        if (!canDownloadHlsVideo(item)) {
            if (item.drm) throw new Error('该清单包含 DRM 保护');
            if (item.encrypted) throw new Error('浏览器内合并暂不支持加密 HLS，请使用 FFmpeg');
            if (item.live) throw new Error('直播清单会持续变化，暂不支持直接合并');
            throw new Error('请先解析出包含分片的媒体清单');
        }

        const lines = item.manifestText.split(/\r?\n/).map((line) => line.trim());
        const parts = [];
        const rangeEnds = new Map();
        let pendingByteRange = '';
        let currentMapIdentity = '';
        let hasMap = false;
        const baseUrl = item.manifestBase || item.url;
        // KEY applies only to subsequent parts, never to earlier clear segments.
        let currentAesKeyUri = '';
        let currentAesIv = '';
        let currentAesMethod = '';
        let mediaSequence = Number(item.hlsMediaSequence) || 0;
        let segmentIndex = 0;

        for (const line of lines) {
            if (!line) continue;
            if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
                const seq = Number.parseInt(line.slice(line.indexOf(':') + 1).trim(), 10);
                if (Number.isFinite(seq)) mediaSequence = seq;
                continue;
            }
            if (line.startsWith('#EXT-X-STREAM-INF:')) {
                throw new Error('这是主清单，请选择已解析出的具体画质');
            }
            if (line.startsWith('#EXT-X-KEY:')) {
                const attributes = parseAttributeList(line);
                const method = String(attributes.METHOD || '').toUpperCase();
                if (method === 'AES-128') {
                    currentAesKeyUri = normalizeUrl(stripQuotes(attributes.URI || ''), baseUrl);
                    if (!currentAesKeyUri) throw new Error('无效的 AES-128 密钥地址');
                    currentAesIv = stripQuotes(attributes.IV || '');
                    currentAesMethod = method;
                } else if (method === 'NONE') {
                    currentAesKeyUri = '';
                    currentAesIv = '';
                    currentAesMethod = '';
                } else if (method && method !== 'NONE') {
                    throw new Error('浏览器内合并暂不支持加密 HLS，请使用 FFmpeg');
                }
                continue;
            }
            if (line.startsWith('#EXT-X-MAP:')) {
                const attributes = parseAttributeList(line);
                const url = normalizeUrl(stripQuotes(attributes.URI || ''), baseUrl);
                if (!url) throw new Error('无效的初始化分片地址');
                const range = parseHlsByteRange(stripQuotes(attributes.BYTERANGE || ''), url, rangeEnds);
                const identity = `${url}|${range}|${currentAesKeyUri}|${currentAesIv}`;
                if (identity !== currentMapIdentity) {
                    if (currentAesKeyUri && !currentAesIv) throw new Error('加密初始化分片缺少 IV');
                    parts.push({ url, range, init: true, keyMethod: currentAesMethod,
                        keyUri: currentAesKeyUri, keyIv: currentAesIv });
                    currentMapIdentity = identity;
                    hasMap = true;
                }
                continue;
            }
            if (line.startsWith('#EXT-X-BYTERANGE:')) {
                pendingByteRange = line.slice(line.indexOf(':') + 1).trim();
                continue;
            }
            if (line.startsWith('#')) continue;

            const url = normalizeUrl(line, baseUrl);
            if (!url) throw new Error('无效的媒体分片地址');
            const range = parseHlsByteRange(pendingByteRange, url, rangeEnds);
            const part = { url, range, init: false };
            if (currentAesMethod === 'AES-128' && currentAesKeyUri) {
                part.keyUri = currentAesKeyUri;
                part.keyIv = currentAesIv;
                part.keyMethod = currentAesMethod;
                part.seq = mediaSequence + segmentIndex;
            }
            parts.push(part);
            segmentIndex += 1;
            pendingByteRange = '';
        }

        if (!segmentIndex || segmentIndex !== item.segmentCount) throw new Error('清单分片数量不完整');
        const firstExtension = extensionFromUrl(parts.find(part => !part.init).url);
        const fragmentedMp4 = hasMap || ['m4s', 'mp4', 'cmfv', 'cmfa'].includes(firstExtension);
        const extension = fragmentedMp4 ? 'mp4' : firstExtension === 'aac' ? 'aac' : 'ts';
        const mime = fragmentedMp4 ? 'video/mp4' : extension === 'aac' ? 'audio/aac' : 'video/mp2t';
        return { parts, extension, mime, segmentCount: segmentIndex };
    }

    function parseHlsByteRange(value, url, rangeEnds) {
        if (!value) return '';
        const match = String(value).match(/^(\d+)(?:@(\d+))?$/);
        if (!match) throw new Error('无效的 HLS BYTERANGE');
        const length = Number(match[1]);
        const start = match[2] === undefined ? rangeEnds.get(url) : Number(match[2]);
        if (length <= 0 || !Number.isSafeInteger(start) || !Number.isSafeInteger(start + length)) {
            throw new Error('无效的 HLS BYTERANGE 偏移或长度');
        }
        const end = start + length - 1;
        rangeEnds.set(url, end + 1);
        return `bytes=${start}-${end}`;
    }

    function parseDashManifest(item, text, baseUrl = item.url) {
        if (item.manifestText === text && item.manifestBase === baseUrl && !item.childrenRemoved) return;
        try {
            const documentNode = new DOMParser().parseFromString(text, 'application/xml');
            if (documentNode.querySelector('parsererror')) return;

            const representations = [...documentNode.querySelectorAll('Representation')];
            const protection = [...documentNode.querySelectorAll('ContentProtection')]
                .map((node) => `${node.getAttribute('schemeIdUri') || ''} ${node.getAttribute('value') || ''}`)
                .join(' ');
            const drm = /widevine|playready|fairplay|cenc|edef8ba9|9a04f079|com\.apple/i.test(protection);
            const mpd = documentNode.documentElement;
            const duration = parseIsoDuration(mpd.getAttribute('mediaPresentationDuration') || '');

            item.kind = 'dash';
            item.mime = item.mime || 'application/dash+xml';
            item.manifestText = text;
            item.manifestBase = baseUrl;
            item.childrenRemoved = false;
            item.representationCount = representations.length;
            item.duration = duration;
            item.drm = item.drm || drm;
            item.updatedAt = Date.now();

            for (const representation of representations) {
                const baseNode = representation.querySelector(':scope > BaseURL');
                if (!baseNode || !baseNode.textContent.trim()) continue;
                const adaptation = representation.closest('AdaptationSet');
                const mime = representation.getAttribute('mimeType') || adaptation?.getAttribute('mimeType') || '';
                const directUrl = normalizeUrl(baseNode.textContent.trim(), baseUrl);
                if (!directUrl || new URL(directUrl).pathname.endsWith('/')) continue;
                const kind = classifyResource(directUrl, mime);
                if (kind !== 'video' && kind !== 'audio') continue;

                upsertResource({
                    url: directUrl,
                    kind,
                    mime,
                    quality: representation.getAttribute('height') ? `${representation.getAttribute('height')}p` : '',
                    bandwidth: Number(representation.getAttribute('bandwidth')) || 0,
                    codecs: representation.getAttribute('codecs') || adaptation?.getAttribute('codecs') || '',
                    source: 'DASH BaseURL',
                    pageUrl: item.pageUrl,
                    pageTitle: item.pageTitle,
                    referrer: item.referrer,
                    parentUrl: item.url,
                    drm
                });
            }

            if (!IS_TOP_FRAME) postResourceToTop(item);
            if (IS_TOP_FRAME) scheduleRender(false);
        } catch (error) {
            console.debug('[视频嗅探] DASH 清单解析失败', error);
        }
    }

    function parseIsoDuration(value) {
        const match = String(value).match(/^P(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i);
        if (!match) return 0;
        return (Number(match[1]) || 0) * 86400
            + (Number(match[2]) || 0) * 3600
            + (Number(match[3]) || 0) * 60
            + (Number(match[4]) || 0);
    }

    function requestManifest(item, userInitiated = true) {
        if (!item || (item.kind !== 'hls' && item.kind !== 'dash')) return Promise.resolve();
        if (manifestRequests.has(item.url)) return manifestRequests.get(item.url).promise;

        item.probeState = 'loading';
        item.probeError = '';
        scheduleRender(false);

        const controller = new AbortController();
        const { signal } = controller;
        const promise = requestMedia(item.url, '', signal, true).then(({ body, baseUrl }) => {
            if (signal.aborted || resources.get(item.url) !== item) return;
            parseManifestText(item, body, baseUrl);
            if (!body || item.manifestText !== body) throw new Error('响应不是有效的媒体清单');
            item.probeState = 'done';
            if (userInitiated) showToast('清单解析完成');
        }).catch(error => {
            if (signal.aborted) return;
            item.probeState = 'error';
            item.probeError = cleanShortText(error.message || '解析失败', 100);
            if (userInitiated) showToast(`清单解析失败：${item.probeError}`);
        }).finally(() => {
            if (manifestRequests.get(item.url)?.controller === controller) manifestRequests.delete(item.url);
            scheduleRender(false);
        });
        manifestRequests.set(item.url, { controller, promise });
        return promise;
    }

    function sameOrigin(url) {
        const origin = new URL(url).origin;
        return origin !== 'null' && origin === location.origin;
    }

    function safeReferrer(item) {
        const ref = normalizeUrl(item.referrer);
        if (!ref || !sameOrigin(ref) || (ref.startsWith('https:') && item.url.startsWith('http:'))) return '';
        return sameOrigin(item.url) ? ref : location.origin + '/';
    }

    function gmGet(url, headers, signal, manifest, maxBytes = 0) {
        return new Promise((resolve, reject) => {
            let handle;
            let settled = false;
            const abort = () => {
                finish(reject, createAbortError());
                try { handle?.abort(); } catch (_) {}
            };
            const finish = (fn, value) => {
                if (settled) return;
                settled = true;
                signal.removeEventListener('abort', abort);
                fn(value);
            };
            signal.addEventListener('abort', abort, { once: true });
            try {
                handle = GM_xmlhttpRequest({
                    method: 'GET', url, headers, anonymous: !sameOrigin(url),
                    responseType: 'arraybuffer', timeout: manifest ? 15000 : 30000,
                    onload: response => finish(resolve, response),
                    onabort: () => finish(reject, createAbortError()),
                    onerror: () => finish(reject, new Error('网络请求失败')),
                    ontimeout: () => finish(reject, new Error('请求超时')),
                    onprogress: event => {
                        const limit = manifest ? MAX_MANIFEST_BYTES : maxBytes;
                        if (limit > 0 && event.loaded > limit) {
                            finish(reject, new RangeError(manifest
                                ? '清单过大'
                                : `媒体超过 ${Math.ceil(limit / 1024 / 1024)} MiB 浏览器内处理上限`));
                            handle?.abort();
                        }
                    }
                });
            } catch (error) { finish(reject, error); }
        });
    }

    async function requestMedia(url, range, signal, manifest = false, maxBytes = 0) {
        if (signal.aborted) throw createAbortError();
        const headers = range ? { Range: range } : {};
        let gm;
        if (typeof GM_xmlhttpRequest === 'function') {
            try {
                gm = await gmGet(url, headers, signal, manifest, maxBytes);
            } catch (error) {
                if (signal.aborted || isAbortError(error) || error instanceof RangeError || !nativeFetch) throw error;
            }
        }
        if (signal.aborted) throw createAbortError();
        // Do not synthesize browser-controlled headers, including on redirects/retries.
        // A WebView may expose GM but deny the host. Let the browser try its normal referrer policy once.
        if (gm && nativeFetch && [0, 401, 403].includes(gm.status)) gm = null;
        const response = gm || await nativeFetch(url, { headers, signal, credentials: 'same-origin' });
        const status = response.status;
        if (!(status >= 200 && status < 300)) {
            throw Object.assign(new Error(`HTTP ${status}`), { status });
        }
        const header = name => gm ? headerValue(gm.responseHeaders, name) : response.headers.get(name);
        const declaredLength = Number(header('content-length'));
        if (maxBytes > 0 && Number.isFinite(declaredLength) && declaredLength > maxBytes) {
            if (!gm) response.body?.cancel().catch(() => {});
            throw new RangeError(`媒体超过 ${Math.ceil(maxBytes / 1024 / 1024)} MiB 浏览器内处理上限`);
        }
        if (range) {
            const actual = header('content-range');
            if (status !== 206 || (actual && actual.split('/')[0].replace(/^bytes /i, 'bytes=') !== range)) {
                if (!gm) response.body?.cancel().catch(() => {});
                throw new RangeError('服务器未返回指定的 HLS 字节范围');
            }
        }
        if (manifest) {
            const baseUrl = normalizeUrl(gm ? gm.finalUrl : response.url, url) || url;
            if (!gm) return { baseUrl, body: await readResponseTextLimited(response, MAX_MANIFEST_BYTES) };
            const data = gm.response ?? gm.responseText;
            if ((data?.byteLength ?? data?.length) > MAX_MANIFEST_BYTES) throw new RangeError('清单过大');
            const body = typeof data === 'string' ? data : textDecoder(header('content-type')).decode(await toArrayBuffer(data));
            return { baseUrl, body };
        }
        const buffer = gm ? await toArrayBuffer(gm.response) : await readResponseArrayBufferLimited(response, maxBytes);
        if (maxBytes > 0 && buffer.byteLength > maxBytes) {
            throw new RangeError(`媒体超过 ${Math.ceil(maxBytes / 1024 / 1024)} MiB 浏览器内处理上限`);
        }
        if (!buffer.byteLength) throw new Error('分片为空');
        if (range) {
            const [start, end] = range.slice(6).split('-').map(Number);
            if (buffer.byteLength !== end - start + 1) throw new RangeError('HLS 分片长度不匹配');
        }
        return buffer;
    }

    async function readResponseArrayBufferLimited(response, maxBytes) {
        if (!maxBytes) return response.arrayBuffer();
        if (!response.body?.getReader) {
            const buffer = await response.arrayBuffer();
            if (buffer.byteLength > maxBytes) {
                throw new RangeError(`媒体超过 ${Math.ceil(maxBytes / 1024 / 1024)} MiB 浏览器内处理上限`);
            }
            return buffer;
        }
        const reader = response.body.getReader();
        const chunks = [];
        let total = 0;
        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                total += value.byteLength;
                if (total > maxBytes) {
                    await reader.cancel().catch(() => {});
                    throw new RangeError(`媒体超过 ${Math.ceil(maxBytes / 1024 / 1024)} MiB 浏览器内处理上限`);
                }
                chunks.push(value);
            }
        } finally {
            reader.releaseLock();
        }
        return concatUint8Arrays(chunks).buffer;
    }

    function headerValue(rawHeaders, name) {
        const pattern = new RegExp(`^${name}:\\s*(.+)$`, 'im');
        const match = String(rawHeaders || '').match(pattern);
        return match ? match[1].trim() : '';
    }

    function filenameFromContentDisposition(value) {
        if (typeof value !== 'string' || !value) return '';
        const utfMatch = value.match(/filename\*\s*=\s*UTF-8''([^;]+)/i);
        if (utfMatch) {
            try {
                return sanitizeFilename(decodeURIComponent(utfMatch[1].trim()), '');
            } catch (_) {
                return sanitizeFilename(utfMatch[1].trim(), '');
            }
        }
        const plainMatch = value.match(/filename\s*=\s*(?:"([^"]+)"|([^;]+))/i);
        return sanitizeFilename((plainMatch && (plainMatch[1] || plainMatch[2])) || '', '');
    }

    function whenDocumentReady(callback) {
        if (document.documentElement) {
            callback();
            return;
        }
        const observer = new MutationObserver(() => {
            if (!document.documentElement) return;
            observer.disconnect();
            callback();
        });
        observer.observe(document, { childList: true });
    }

    function createUi() {
        if (ui || !document.documentElement) return;

        const host = document.createElement('div');
        host.dataset.videoResourceSniffer = 'true';
        host.dataset.version = SCRIPT_VERSION;
        host.style.cssText = 'all:initial!important;position:fixed!important;z-index:2147483647!important;display:block!important;pointer-events:none!important;';
        const shadow = host.attachShadow({ mode: 'closed' });

        const style = document.createElement('style');
        style.textContent = createUiStyles();
        shadow.append(style);

        const fab = createElement('button', 'vrd-fab');
        fab.type = 'button';
        fab.title = '点击打开，拖动调整位置';
        fab.setAttribute('aria-label', '打开视频资源列表，当前未发现资源');
        fab.append(createDownloadIcon(), createElement('span', 'vrd-badge'));

        const dialog = createElement('dialog', 'vrd-dialog');
        dialog.setAttribute('closedby', 'any');
        dialog.setAttribute('aria-labelledby', 'vrd-title');

        const panel = createElement('section', 'vrd-panel');
        const header = createElement('header', 'vrd-header');
        const headingWrap = createElement('div', 'vrd-heading-wrap');
        const title = createElement('h2', 'vrd-title', '视频资源');
        title.id = 'vrd-title';
        const summary = createElement('p', 'vrd-summary', '正在监听网页媒体请求');
        headingWrap.append(title, summary);

        const closeForm = document.createElement('form');
        closeForm.method = 'dialog';
        const headerActions = createElement('div', 'vrd-header-actions');
        const fullscreenButton = createElement('button', 'vrd-icon-button vrd-fullscreen-button');
        fullscreenButton.type = 'button';
        fullscreenButton.title = '全屏显示';
        fullscreenButton.setAttribute('aria-label', '全屏显示视频资源列表');
        fullscreenButton.setAttribute('aria-pressed', 'false');
        fullscreenButton.append(createFullscreenIcon());
        const closeButton = createElement('button', 'vrd-icon-button', '×');
        closeButton.type = 'submit';
        closeButton.setAttribute('aria-label', '关闭视频资源列表');
        closeForm.append(closeButton);
        headerActions.append(fullscreenButton, closeForm);
        header.append(headingWrap, headerActions);

        const toolbar = createElement('div', 'vrd-toolbar');
        const scanButton = createElement('button', 'vrd-secondary-button', '重新扫描');
        scanButton.type = 'button';
        const clearButton = createElement('button', 'vrd-secondary-button', '清空');
        clearButton.type = 'button';
        toolbar.append(scanButton, clearButton);

        const empty = createElement('div', 'vrd-empty');
        const emptyIcon = createDownloadIcon();
        emptyIcon.classList.add('vrd-empty-icon');
        const emptyTitle = createElement('strong', '', '尚未发现可下载视频');
        const emptyText = createElement('p', '', '开始播放视频后，脚本会从媒体标签和网络请求中识别资源。');
        empty.append(emptyIcon, emptyTitle, emptyText);

        const list = createElement('ul', 'vrd-list');
        list.setAttribute('aria-label', '已发现的视频资源');

        const footer = createElement('footer', 'vrd-footer', `仅下载你有权保存的内容。 · v${SCRIPT_VERSION}`);
        const liveRegion = createElement('div', 'vrd-visually-hidden');
        liveRegion.setAttribute('aria-live', 'polite');
        liveRegion.setAttribute('aria-atomic', 'true');

        panel.append(header, toolbar, empty, list, footer, liveRegion);
        dialog.append(panel);
        shadow.append(fab, dialog);
        const mountHost = () => {
            if (!host.isConnected && document.documentElement) {
                (document.body || document.documentElement).append(host);
            }
        };
        mountHost();
        // X/React 在首屏水合和路由更新时可能移除注入节点；仅在其被移除时重新挂载。
        const mountObserver = new MutationObserver(mountHost);
        mountObserver.observe(document, { childList: true, subtree: true });

        ui = { host, shadow, fab, dialog, fullscreenButton, summary, scanButton, clearButton, empty, list, liveRegion, mountObserver };

        applyFabPosition(defaultFabPosition());
        installFabInteractions();
        restoreFabPosition();
        fullscreenButton.addEventListener('click', toggleDialogFullscreen);
        scanButton.addEventListener('click', () => {
            scanDocument();
            seenPerformanceUrls.clear();
            scanPerformance();
            // 对已有但未解析的 HLS 也尝试拉取
            for (const item of resources.values()) {
                if ((item.kind === 'hls' || item.kind === 'dash') && !item.manifestText && !manifestRequests.has(item.url)) {
                    requestManifest(item, false);
                }
            }
            showToast('已重新扫描当前页面');
        });
        clearButton.addEventListener('click', () => {
            clearAllResources();
            showToast('资源列表已清空');
        });
        dialog.addEventListener('close', () => {
            list.replaceChildren();
            fab.focus();
        });
        installDialogLightDismiss(dialog);

        renderUi();
    }

    function defaultFabPosition() {
        return { mode: 'right-offset', top: clampFabTop(innerHeight - 59) };
    }

    function clampFabTop(value) {
        const buttonHeight = ui?.fab?.offsetHeight || 39;
        const maximum = Math.max(10, innerHeight - buttonHeight - 10);
        const number = Number(value);
        return Math.min(Math.max(Number.isFinite(number) ? number : maximum, 10), maximum);
    }

    function applyFabPosition(position) {
        if (!ui) return;
        const legacyModes = { floating: 'right-offset', left: 'left-edge', right: 'right-edge' };
        const requestedMode = legacyModes[position?.mode] || position?.mode;
        const mode = ['left-offset', 'left-edge', 'right-offset', 'right-edge'].includes(requestedMode)
            ? requestedMode
            : 'right-offset';
        const top = clampFabTop(position?.top);
        const { host } = ui;

        host.dataset.fabPosition = mode;
        host.style.setProperty('top', `${top}px`, 'important');
        host.style.setProperty('bottom', 'auto', 'important');
        if (mode.startsWith('left')) {
            host.style.setProperty('left', mode === 'left-edge' ? '0px' : '18px', 'important');
            host.style.setProperty('right', 'auto', 'important');
        } else {
            host.style.setProperty('left', 'auto', 'important');
            host.style.setProperty('right', mode === 'right-edge' ? '0px' : '18px', 'important');
        }
        ui.fabPosition = { mode, top };
    }

    async function restoreFabPosition() {
        if (typeof GM_getValue !== 'function') return;
        try {
            const stored = await Promise.resolve(GM_getValue(FAB_POSITION_KEY, null));
            if (stored && ui && ui.host.dataset.dragging !== 'true') applyFabPosition(stored);
        } catch (error) {
            console.debug('[视频嗅探] 悬浮按钮位置读取失败', error);
        }
    }

    function saveFabPosition(position) {
        if (typeof GM_setValue !== 'function') return;
        try {
            const result = GM_setValue(FAB_POSITION_KEY, position);
            if (result && typeof result.catch === 'function') result.catch(() => {});
        } catch (error) {
            console.debug('[视频嗅探] 悬浮按钮位置保存失败', error);
        }
    }

    function installFabInteractions() {
        const { fab, host } = ui;
        let gesture = null;
        let suppressClick = false;
        let resizeTimer = 0;

        fab.addEventListener('click', (event) => {
            if (suppressClick) {
                event.preventDefault();
                event.stopImmediatePropagation();
                suppressClick = false;
                return;
            }
            openDialog();
        });

        fab.addEventListener('pointerdown', (event) => {
            if (!event.isPrimary || (event.pointerType === 'mouse' && event.button !== 0)) return;
            const rect = fab.getBoundingClientRect();
            gesture = {
                pointerId: event.pointerId,
                startX: event.clientX,
                startY: event.clientY,
                offsetX: event.clientX - rect.left,
                offsetY: event.clientY - rect.top,
                startMode: ui.fabPosition?.mode || 'right-offset',
                dragging: false
            };
            try {
                fab.setPointerCapture(event.pointerId);
            } catch (_) {
                // Pointer capture is an enhancement; document-level fallback is unnecessary for modern userscript targets.
            }
        });

        fab.addEventListener('pointermove', (event) => {
            if (!gesture || event.pointerId !== gesture.pointerId) return;
            const deltaX = event.clientX - gesture.startX;
            const deltaY = event.clientY - gesture.startY;
            if (!gesture.dragging && Math.abs(deltaX) <= 6 && Math.abs(deltaY) <= 6) return;

            gesture.dragging = true;
            event.preventDefault();
            host.dataset.dragging = 'true';
            const width = fab.offsetWidth || 39;
            const left = Math.min(Math.max(event.clientX - gesture.offsetX, 0), Math.max(0, innerWidth - width));
            const top = clampFabTop(event.clientY - gesture.offsetY);
            host.style.setProperty('left', `${left}px`, 'important');
            host.style.setProperty('right', 'auto', 'important');
            host.style.setProperty('top', `${top}px`, 'important');
        });

        const finishDrag = (event) => {
            if (!gesture || event.pointerId !== gesture.pointerId) return;
            const activeGesture = gesture;
            gesture = null;
            try {
                fab.releasePointerCapture(event.pointerId);
            } catch (_) {
                // The browser may already have released capture on pointercancel.
            }
            delete host.dataset.dragging;
            if (!activeGesture.dragging) return;

            const deltaX = event.clientX - activeGesture.startX;
            let mode = activeGesture.startMode;
            if (event.type !== 'pointercancel' && Math.abs(deltaX) > 18) {
                const edgeZone = Math.min(90, innerWidth * 0.22);
                if (event.clientX <= edgeZone) mode = 'left-edge';
                else if (event.clientX >= innerWidth - edgeZone) mode = 'right-edge';
                else mode = event.clientX < innerWidth / 2 ? 'left-offset' : 'right-offset';
            }
            const position = { mode, top: clampFabTop(Number.parseFloat(host.style.top)) };
            applyFabPosition(position);
            saveFabPosition(position);
            suppressClick = true;
            window.setTimeout(() => { suppressClick = false; }, 0);
        };

        fab.addEventListener('pointerup', finishDrag);
        fab.addEventListener('pointercancel', finishDrag);
        window.addEventListener('resize', () => {
            clearTimeout(resizeTimer);
            resizeTimer = window.setTimeout(() => {
                if (!ui?.fabPosition) return;
                applyFabPosition(ui.fabPosition);
                saveFabPosition(ui.fabPosition);
            }, 120);
        }, { passive: true });
    }

    function toggleDialogFullscreen() {
        if (!ui) return;
        const fullscreen = ui.dialog.dataset.fullscreen !== 'true';
        ui.dialog.dataset.fullscreen = String(fullscreen);
        ui.fullscreenButton.setAttribute('aria-pressed', String(fullscreen));
        ui.fullscreenButton.setAttribute('aria-label', fullscreen ? '退出全屏显示' : '全屏显示视频资源列表');
        ui.fullscreenButton.title = fullscreen ? '退出全屏' : '全屏显示';
        updateFullscreenIcon(ui.fullscreenButton, fullscreen);
    }

    function createUiStyles() {
        return `
            :host { color-scheme: light dark; font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
            *, *::before, *::after { box-sizing: border-box; }
            button, a { font: inherit; }
            button:focus-visible, a:focus-visible { outline: 3px solid #b8ff5a; outline-offset: 2px; }
            .vrd-fab { --vrd-edge-x: 0px; pointer-events: auto; position: relative; display: grid; place-items: center; width: 39px; height: 39px; margin: 0; padding: 0; border: 1px solid rgba(255,255,255,.22); border-radius: 13px; color: #f8fafc; background: linear-gradient(145deg, #17213d, #0b1022); box-shadow: 0 9px 25px rgba(2,6,23,.38), inset 0 1px rgba(255,255,255,.13); cursor: grab; touch-action: none; user-select: none; transform: translate3d(var(--vrd-edge-x), 0, 0); transition: transform .18s ease, box-shadow .18s ease; }
            .vrd-fab:hover, .vrd-fab:focus-visible { --vrd-edge-x: 0px; transform: translate3d(var(--vrd-edge-x), -2px, 0); box-shadow: 0 12px 29px rgba(2,6,23,.46), inset 0 1px rgba(255,255,255,.16); }
            :host([data-fab-position="left-edge"]) .vrd-fab { --vrd-edge-x: -14px; border-radius: 5px 13px 13px 5px; }
            :host([data-fab-position="right-edge"]) .vrd-fab { --vrd-edge-x: 14px; border-radius: 13px 5px 5px 13px; }
            :host([data-fab-position="right-edge"]) .vrd-badge { inset: -5px auto auto -5px; }
            :host([data-dragging="true"]) .vrd-fab { --vrd-edge-x: 0px; border-radius: 50%; cursor: grabbing; transition: none; }
            .vrd-fab[data-active="true"] { color: #101827; background: linear-gradient(145deg, #c9ff71, #8eea31); border-color: rgba(16,24,39,.15); }
            .vrd-fab[data-flash="true"] { animation: vrd-pulse .8s ease-out; }
            .vrd-download-icon { width: 19px; height: 19px; fill: none; stroke: currentColor; stroke-width: 1.9; stroke-linecap: round; stroke-linejoin: round; }
            .vrd-fullscreen-icon { width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
            .vrd-badge { position: absolute; inset: -5px -5px auto auto; min-width: 18px; height: 18px; padding: 0 4px; display: none; place-items: center; border: 2px solid #fff; border-radius: 999px; color: #fff; background: #ef4444; font-size: 9px; font-weight: 800; line-height: 1; }
            .vrd-badge[data-visible="true"] { display: grid; }
            .vrd-dialog { pointer-events: auto; width: 92vw; width: calc(100vw - 28px); max-width: 720px; max-height: 82vh; margin: auto; padding: 0; border: 1px solid rgba(148,163,184,.34); border-radius: 22px; color: #e7edf8; background: #0c1325; box-shadow: 0 28px 90px rgba(2,6,23,.58); overflow: hidden; }
            .vrd-dialog:modal, .vrd-player-dialog:modal { overscroll-behavior: contain; }
            .vrd-dialog::backdrop { background: rgba(3,7,18,.66); backdrop-filter: blur(4px); overflow: hidden; overscroll-behavior: contain; }
            .vrd-panel { display: flex; flex-direction: column; max-height: 82vh; }
            .vrd-dialog[data-fullscreen="true"] { width: 100vw; max-width: none; height: 100vh; max-height: none; margin: 0; border: 0; border-radius: 0; }
            .vrd-dialog[data-fullscreen="true"] .vrd-panel { height: 100vh; max-height: none; }
            .vrd-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 18px; padding: 20px 20px 14px; border-bottom: 1px solid rgba(148,163,184,.16); background: radial-gradient(circle at 15% 0, rgba(142,234,49,.13), transparent 42%); }
            .vrd-heading-wrap { min-width: 0; }
            .vrd-header-actions { display: flex; flex: none; align-items: center; gap: 7px; }
            .vrd-title { margin: 0; color: #f8fafc; font-size: 21px; font-weight: 780; letter-spacing: -.02em; }
            .vrd-summary { margin: 5px 0 0; color: #9daac0; font-size: 13px; line-height: 1.45; }
            .vrd-icon-button { display: grid; place-items: center; width: 36px; height: 36px; padding: 0; border: 1px solid rgba(148,163,184,.2); border-radius: 12px; color: #cbd5e1; background: rgba(255,255,255,.04); font-size: 25px; line-height: 1; cursor: pointer; }
            .vrd-fullscreen-button { padding: 0; }
            .vrd-toolbar { display: flex; gap: 8px; padding: 12px 20px; border-bottom: 1px solid rgba(148,163,184,.12); }
            .vrd-secondary-button, .vrd-action-button { min-height: 34px; padding: 7px 11px; border: 1px solid rgba(148,163,184,.24); border-radius: 10px; color: #d9e2f2; background: rgba(255,255,255,.045); cursor: pointer; }
            .vrd-secondary-button:hover, .vrd-action-button:hover { border-color: rgba(184,255,90,.58); background: rgba(184,255,90,.09); }
            .vrd-action-button[data-primary="true"] { color: #101827; border-color: #a9f455; background: #a9f455; font-weight: 750; }
            .vrd-action-button:disabled { color: #708097; border-color: rgba(148,163,184,.12); background: rgba(255,255,255,.025); cursor: not-allowed; }
            .vrd-empty { display: grid; justify-items: center; gap: 8px; padding: 48px 24px 52px; color: #9daac0; text-align: center; }
            .vrd-empty[hidden] { display: none; }
            .vrd-empty strong { color: #e7edf8; font-size: 16px; }
            .vrd-empty p { max-width: 42ch; margin: 0; font-size: 13px; line-height: 1.55; }
            .vrd-empty-icon { width: 38px; height: 38px; color: #8eea31; }
            .vrd-list { flex: 1 1 auto; min-height: 0; margin: 0; padding: 8px 12px 14px; overflow: auto; overscroll-behavior: contain; scrollbar-gutter: stable; list-style: none; scrollbar-color: #48566e transparent; }
            .vrd-resource { margin: 8px 0; padding: 14px; border: 1px solid rgba(148,163,184,.16); border-radius: 15px; background: rgba(255,255,255,.032); }
            .vrd-resource:hover { border-color: rgba(148,163,184,.3); }
            .vrd-resource-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
            .vrd-resource-title { min-width: 0; margin: 0; color: #f1f5f9; font-size: 14px; font-weight: 720; overflow-wrap: anywhere; }
            .vrd-chips { display: flex; flex: none; flex-wrap: wrap; justify-content: flex-end; gap: 5px; }
            .vrd-chip { padding: 3px 7px; border-radius: 999px; color: #cbd5e1; background: rgba(148,163,184,.13); font-size: 11px; font-weight: 700; }
            .vrd-chip[data-accent="true"] { color: #16200d; background: #b8ff5a; }
            .vrd-chip[data-danger="true"] { color: #fecaca; background: rgba(239,68,68,.17); }
            .vrd-url { display: block; margin: 9px 0 0; color: #8fa2be; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 11px; line-height: 1.5; overflow-wrap: anywhere; text-decoration: none; }
            .vrd-url:hover { color: #b8ff5a; text-decoration: underline; }
            .vrd-meta { margin: 7px 0 0; color: #8291a8; font-size: 11px; line-height: 1.45; }
            .vrd-error { color: #fca5a5; }
            .vrd-download-status { margin: 9px 0 0; padding: 8px 10px; border: 1px solid rgba(184,255,90,.22); border-radius: 9px; color: #dff7c2; background: rgba(184,255,90,.07); font-size: 12px; line-height: 1.45; }
            .vrd-actions { display: flex; flex-wrap: wrap; gap: 7px; margin-top: 12px; }
            .vrd-fit { width: calc(100vw - 32px); max-width: 440px; width: min(440px, calc(100vw - 32px)); padding: 18px; overflow: auto; font-size: 14px; line-height: 1.55; }
            .vrd-fit p { margin: 10px 0; overflow-wrap: anywhere; }
            .vrd-fit label { display: flex; align-items: center; gap: 6px; }
            .vrd-fit input { width: 6em; padding: 8px; background: #070c1a; color: inherit; border: 1px solid #8291a8; border-radius: 8px; font-size: 16px; }
            .vrd-footer { padding: 11px 20px 13px; border-top: 1px solid rgba(148,163,184,.12); color: #74839a; font-size: 11px; line-height: 1.45; }
            .vrd-toast { pointer-events: none; position: fixed; right: 0; bottom: 72px; max-width: 360px; max-width: min(360px, calc(100vw - 28px)); padding: 10px 13px; border: 1px solid rgba(184,255,90,.32); border-radius: 11px; color: #eaf7dc; background: #152018; box-shadow: 0 12px 30px rgba(2,6,23,.38); font-size: 13px; animation: vrd-toast-in .18s ease-out; }
            .vrd-toast[data-in-dialog="true"] { position: absolute; right: 14px; bottom: 14px; z-index: 5; }
            .vrd-visually-hidden { position: absolute !important; width: 1px !important; height: 1px !important; margin: -1px !important; padding: 0 !important; border: 0 !important; clip-path: inset(50%) !important; overflow: hidden !important; white-space: nowrap !important; }
            @keyframes vrd-pulse { 0% { box-shadow: 0 0 0 0 rgba(184,255,90,.62); } 100% { box-shadow: 0 0 0 18px rgba(184,255,90,0); } }
            @keyframes vrd-toast-in { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: translateY(0); } }
            @media (max-width: 560px) {
                .vrd-dialog { width: 100vw; max-width: none; max-height: 86vh; margin: auto 0 0; border-radius: 20px 20px 0 0; border-bottom: 0; }
                .vrd-panel { max-height: 86vh; }
                .vrd-header { padding: 17px 16px 12px; }
                .vrd-toolbar { padding-inline: 16px; }
                .vrd-list { padding-inline: 8px; }
                .vrd-resource-head { display: block; }
                .vrd-chips { justify-content: flex-start; margin-top: 8px; }
                .vrd-footer { padding-inline: 16px; }
            }
            .vrd-player-dialog { pointer-events: auto; width: 92vw; max-width: 860px; max-height: 94vh; margin: auto; padding: 0; border: 1px solid rgba(148,163,184,.34); border-radius: 18px; color: #e7edf8; background: #070c1a; box-shadow: 0 30px 100px rgba(0,0,0,.75); overflow: hidden; }
            .vrd-player-dialog[data-fallback-modal="true"] { position: fixed; top: 50%; left: 50%; margin: 0; transform: translate(-50%, -50%); z-index: 2147483647; }
            .vrd-player-dialog::backdrop { background: rgba(0,0,0,.78); backdrop-filter: blur(6px); overflow: hidden; overscroll-behavior: contain; }
            .vrd-player-panel { display: flex; flex-direction: column; width: 100%; min-width: 0; }
            .vrd-player-header { display: flex; align-items: center; justify-content: space-between; gap: 10px; min-width: 0; padding: 10px 14px; border-bottom: 1px solid rgba(148,163,184,.15); background: #0c1325; }
            .vrd-player-title { flex: 1 1 0; min-width: 0; margin: 0; color: #f8fafc; font-size: 13px; font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
            .vrd-player-controls { display: flex; flex: 0 0 auto; align-items: center; gap: 6px; }
            .vrd-player-mode-button { height: 32px; padding: 0 9px; border: 1px solid rgba(148,163,184,.28); border-radius: 10px; color: #d9e2f2; background: rgba(255,255,255,.06); font-size: 12px; font-weight: 600; line-height: 1; white-space: nowrap; cursor: pointer; }
            .vrd-player-mode-button:hover { border-color: rgba(184,255,90,.58); background: rgba(184,255,90,.1); }
            .vrd-player-mode-button[aria-pressed="true"] { color: #101827; border-color: #a9f455; background: #a9f455; }
            .vrd-player-wrap { position: relative; display: block; margin: 0 auto; padding: 0; background: #000; overflow: hidden; line-height: 0; }
            .vrd-player-video { display: block; width: 100%; height: 100%; min-width: 0; margin: 0; padding: 0; object-fit: contain; background: #000; outline: none; }
            .vrd-player-dialog[data-fit-mode="cover"] .vrd-player-video,
            .vrd-player-video[data-fit-mode="cover"]:fullscreen,
            .vrd-player-video[data-fit-mode="cover"]:-webkit-full-screen { object-fit: cover; }
            @media (prefers-reduced-motion: reduce) {
                .vrd-fab, .vrd-fab[data-flash="true"], .vrd-toast { animation: none; transition: none; }
            }
            @media (prefers-contrast: more) {
                .vrd-dialog, .vrd-resource, .vrd-action-button, .vrd-secondary-button, .vrd-player-dialog { border-color: #94a3b8; }
            }
        `;
    }

    function createElement(tagName, className = '', text = '') {
        const element = document.createElement(tagName);
        if (className) element.className = className;
        if (text) element.textContent = text;
        return element;
    }

    function createDownloadIcon() {
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('aria-hidden', 'true');
        svg.classList.add('vrd-download-icon');
        const paths = ['M12 3v11', 'm7.5 10.5 4.5 4.5 4.5-4.5', 'M5 20h14'];
        for (const data of paths) {
            const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
            path.setAttribute('d', data);
            svg.append(path);
        }
        return svg;
    }

    function createFullscreenIcon() {
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('aria-hidden', 'true');
        svg.classList.add('vrd-fullscreen-icon');
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('d', 'M9 4H4v5 M15 4h5v5 M20 15v5h-5 M4 15v5h5');
        svg.append(path);
        return svg;
    }

    function updateFullscreenIcon(button, fullscreen) {
        const path = button.querySelector('.vrd-fullscreen-icon path');
        if (!path) return;
        path.setAttribute('d', fullscreen
            ? 'M4 9h5V4 M20 9h-5V4 M20 15h-5v5 M4 15h5v5'
            : 'M9 4H4v5 M15 4h5v5 M20 15v5h-5 M4 15v5h5');
    }

    function installDialogLightDismiss(dialog) {
        if (typeof HTMLDialogElement === 'undefined' || 'closedBy' in HTMLDialogElement.prototype) return;
        dialog.addEventListener('click', (event) => {
            if (event.target !== dialog) return;
            const rect = dialog.getBoundingClientRect();
            const inside = rect.top <= event.clientY
                && event.clientY <= rect.bottom
                && rect.left <= event.clientX
                && event.clientX <= rect.right;
            if (!inside) dialog.close();
        });
    }

    function openDialog() {
        if (!ui) {
            createUi();
            if (!ui) return;
        }
        if (typeof ui.dialog.showModal === 'function') {
            if (!ui.dialog.open) ui.dialog.showModal();
        } else {
            ui.dialog.setAttribute('open', '');
        }
        renderUi();
    }

    function scheduleRender(isNewResource) {
        if (isNewResource) {
            unannouncedCount += 1;
            if (!announceTimer) announceTimer = window.setTimeout(announceNewResources, 450);
        }
        if (renderTimer) return;
        renderTimer = window.setTimeout(() => {
            renderTimer = 0;
            renderUi(isNewResource);
        }, 60);
    }

    function announceNewResources() {
        announceTimer = 0;
        if (!ui || !unannouncedCount) return;
        ui.liveRegion.textContent = `新发现 ${unannouncedCount} 个媒体资源`;
        unannouncedCount = 0;
    }

    function clearAllResources() {
        scanGeneration++;
        ui?.closePlayer?.();
        for (const item of resources.values()) removeResource(item);
        scannedScripts = new WeakSet();
        unannouncedCount = 0;
        seenPerformanceUrls.clear();
        knownHlsSegmentUrls.clear();
        blobMediaSeen = false;
        scheduleRender(false);
    }

    function resourcePriority(item) {
        if (item.kind === 'video' || item.kind === 'audio') return 0;
        if (item.sources.has('HLS 音轨') || item.sources.has('HLS I-Frame')) return 4;
        if (canDownloadHlsVideo(item)) return 1;
        if (item.kind === 'hls') return 2;
        return item.kind === 'dash' ? 3 : 9;
    }

    function compareResources(a, b) {
        return resourcePriority(a) - resourcePriority(b)
            || b.bandwidth - a.bandwidth || b.discoveredAt - a.discoveredAt;
    }

    function renderUi(flash = false) {
        if (!ui) return;
        const count = resources.size;
        ui.fab.dataset.active = String(count > 0);
        ui.fab.dataset.flash = String(Boolean(flash && count));
        ui.fab.setAttribute('aria-label', `打开视频资源列表，已发现 ${count} 项`);
        const badge = ui.fab.querySelector('.vrd-badge');
        badge.textContent = count > 99 ? '99+' : String(count);
        badge.dataset.visible = String(count > 0);
        if (flash) window.setTimeout(() => { if (ui) ui.fab.dataset.flash = 'false'; }, 850);
        if (!ui.dialog.hasAttribute('open')) return;
        const items = [...resources.values()].sort(compareResources);
        const directCount = items.filter(item => item.kind === 'video' || item.kind === 'audio').length;
        const manifestCount = items.filter(item => item.kind === 'hls' || item.kind === 'dash').length;

        ui.summary.textContent = items.length
            ? `已发现 ${directCount} 个直链、${manifestCount} 个流媒体清单`
            : blobMediaSeen
                ? '检测到 Blob/MSE 播放；请继续播放，等待清单或网络资源出现'
                : '正在监听网页媒体请求';
        ui.empty.hidden = items.length > 0;
        const fragment = document.createDocumentFragment();
        for (const item of items) fragment.append(createResourceRow(item));
        ui.list.replaceChildren(fragment);
    }

    function createResourceRow(item) {
        const row = createElement('li', 'vrd-resource');
        const head = createElement('div', 'vrd-resource-head');
        const title = createElement('h3', 'vrd-resource-title', displayFilename(item));
        const chips = createElement('div', 'vrd-chips');
        chips.append(createChip(KIND_LABELS[item.kind] || '媒体', true));
        if (item.twitterGif) chips.append(createChip('X GIF', true));
        if (item.quality) chips.append(createChip(item.quality));
        if (item.mediaSize) chips.append(createChip(`视频 ${formatBytes(item.mediaSize)}`));
        else if (item.size) chips.append(createChip(item.kind === 'hls' || item.kind === 'dash' ? `清单 ${formatBytes(item.size)}` : formatBytes(item.size)));
        if (item.duration) chips.append(createChip(formatDuration(item.duration)));
        if (item.live) chips.append(createChip('直播'));
        if (item.encrypted && !item.drm) chips.append(createChip('加密'));
        if (item.drm) chips.append(createChip('DRM', false, true));
        head.append(title, chips);

        const link = createElement('a', 'vrd-url', compactUrl(item.url));
        link.href = item.url;
        link.target = '_blank';
        link.rel = 'noopener';

        const metaParts = [];
        if (item.bandwidth) metaParts.push(formatBitrate(item.bandwidth));
        if (item.codecs) metaParts.push(item.codecs);
        if (item.segmentCount) metaParts.push(`${item.segmentCount} 个分片`);
        if (item.representationCount) metaParts.push(`${item.representationCount} 个轨道/画质`);
        if (item.source) metaParts.push(`来源：${item.source}`);
        const meta = createElement('p', 'vrd-meta', metaParts.join(' · ') || '已从当前页面识别');

        const actions = createElement('div', 'vrd-actions');
        if (!item.drm) {
            const directResource = item.kind === 'video' || item.kind === 'audio';
            const downloadableHls = canDownloadHlsVideo(item);
            if (item.processState) {
                const busyButton = actionButton(processStateLabel(item), true);
                busyButton.disabled = true;
                const cancelButton = actionButton('取消处理');
                cancelButton.addEventListener('click', () => cancelMediaExport(item));
                actions.append(busyButton, cancelButton);
            } else if (directResource) {
                if (item.twitterGif) {
                    const gifButton = actionButton('下载 GIF', true);
                    gifButton.addEventListener('click', () => { void exportProcessedMedia(item, 'gif'); });
                    const trimMp4Button = actionButton('去黑边 MP4');
                    trimMp4Button.addEventListener('click', () => { void exportProcessedMedia(item, 'trim-mp4'); });
                    const downloadButton = actionButton('下载');
                    downloadButton.addEventListener('click', () => downloadResource(item));
                    actions.append(gifButton, trimMp4Button, downloadButton);
                } else {
                    const downloadButton = actionButton('下载', true);
                    downloadButton.addEventListener('click', () => downloadResource(item));
                    actions.append(downloadButton);
                    if (canProcessMp4InBrowser(item)) {
                        const trimMp4Button = actionButton('去黑边 MP4');
                        trimMp4Button.addEventListener('click', () => { void exportProcessedMedia(item, 'trim-mp4'); });
                        actions.append(trimMp4Button);
                    }
                    if (canExportGifInBrowser(item)) {
                        const gifButton = actionButton('下载 GIF');
                        gifButton.addEventListener('click', () => { void exportProcessedMedia(item, 'gif'); });
                        actions.append(gifButton);
                    }
                }
                if (item.readyProcessedUrl) {
                    const saveResultButton = actionButton('保存结果');
                    saveResultButton.addEventListener('click', () => { void saveProcessedDownload(item); });
                    actions.append(saveResultButton);
                }
                const playButton = actionButton('▶ 在线播放');
                playButton.addEventListener('click', () => openVideoPlayerModal(item, item.url));
                const extButton = actionButton('外部下载');
                extButton.addEventListener('click', () => openInExternalDownloader(item));
                actions.append(playButton, extButton);
            } else if (item.downloadState) {
                const progressButton = actionButton(hlsDownloadProgressLabel(item), true);
                progressButton.disabled = true;
                const cancelButton = actionButton('取消下载');
                cancelButton.addEventListener('click', () => cancelHlsDownload(item));
                actions.append(progressButton, cancelButton);
            } else if (item.readyDownloadUrl) {
                const playButton = actionButton('▶ 在线播放', true);
                const previewUrl = item.kind === 'hls' ? item.url : item.readyDownloadUrl;
                playButton.addEventListener('click', () => openVideoPlayerModal(item, previewUrl));
                const saveButton = actionButton('保存视频');
                saveButton.addEventListener('click', () => { void savePreparedVideo(item); });
                actions.append(playButton, saveButton);
                if (canProcessMp4InBrowser(item)) {
                    const trimMp4Button = actionButton('去黑边 MP4');
                    trimMp4Button.addEventListener('click', () => { void exportProcessedMedia(item, 'trim-mp4'); });
                    actions.append(trimMp4Button);
                }
                if (item.readyProcessedUrl) {
                    const saveResultButton = actionButton('保存结果');
                    saveResultButton.addEventListener('click', () => { void saveProcessedDownload(item); });
                    actions.append(saveResultButton);
                }
                const extButton = actionButton('1DM 外部下载');
                extButton.addEventListener('click', () => openInExternalDownloader(item));
                const rebuildButton = actionButton('重新合并');
                rebuildButton.addEventListener('click', () => downloadHlsVideo(item));
                actions.append(extButton, rebuildButton);
            } else if (downloadableHls) {
                const videoButton = actionButton('下载视频', true);
                videoButton.addEventListener('click', () => downloadHlsVideo(item));
                const playButton = actionButton('▶ 在线播放');
                playButton.addEventListener('click', () => openVideoPlayerModal(item, item.url));
                const extButton = actionButton('1DM 外部下载');
                extButton.addEventListener('click', () => openInExternalDownloader(item));
                actions.append(videoButton, playButton, extButton);
            }

            if (fitInputName(item) && !item.processState) {
                const fitButton = actionButton('适配外部播放器');
                fitButton.addEventListener('click', () => openFitDialog(item));
                const trimButton = actionButton('自动去黑边');
                trimButton.addEventListener('click', () => openTrimDialog(item));
                actions.append(fitButton, trimButton);
            }

            if (item.kind === 'hls' || item.kind === 'dash') {
                const manifestButton = actionButton('下载清单', !downloadableHls && !item.downloadState);
                manifestButton.addEventListener('click', () => downloadResource(item));
                actions.append(manifestButton);
            }

            if (item.kind === 'hls' || item.kind === 'dash') {
                const ffmpegButton = actionButton('复制 FFmpeg');
                ffmpegButton.addEventListener('click', () => copyText(createFfmpegCommand(item), 'FFmpeg 命令已复制'));
                const nm3u8Button = actionButton('复制 N_m3u8DL');
                nm3u8Button.addEventListener('click', () => copyText(createNm3u8Command(item), 'N_m3u8DL-RE 命令已复制'));
                actions.append(ffmpegButton, nm3u8Button);
            }
        }

        if (item.kind === 'hls' || item.kind === 'dash') {
            const parseButton = actionButton(item.probeState === 'loading' ? '解析中…' : '解析清单');
            parseButton.disabled = item.probeState === 'loading';
            parseButton.addEventListener('click', () => requestManifest(item));
            actions.append(parseButton);
        }

        const openButton = actionButton('打开');
        openButton.addEventListener('click', () => openResource(item));
        const copyButton = actionButton('复制链接');
        copyButton.addEventListener('click', () => copyText(item.url, '资源链接已复制'));
        const removeButton = actionButton('移除');
        removeButton.addEventListener('click', () => {
            removeResource(item);
            scheduleRender(false);
        });
        actions.append(openButton, copyButton, removeButton);

        row.append(head, link, meta);
        if (item.probeError) row.append(createElement('p', 'vrd-meta vrd-error', `清单解析失败：${item.probeError}`));
        if (item.drm) row.append(createElement('p', 'vrd-meta vrd-error', '该清单声明了 DRM/受保护媒体，脚本不提供解密或下载操作。'));
        else if (item.encrypted) row.append(createElement('p', 'vrd-meta', 'AES-128 分片合并需要浏览器支持 WebCrypto。'));
        if (item.downloadMessage) row.append(createElement('p', 'vrd-download-status', item.downloadMessage));
        row.append(actions);
        return row;
    }

    function createChip(text, accent = false, danger = false) {
        const chip = createElement('span', 'vrd-chip', text);
        if (accent) chip.dataset.accent = 'true';
        if (danger) chip.dataset.danger = 'true';
        return chip;
    }

    function actionButton(text, primary = false) {
        const button = createElement('button', 'vrd-action-button', text);
        button.type = 'button';
        if (primary) button.dataset.primary = 'true';
        return button;
    }

    function displayFilename(item) {
        if (item.filename) return item.filename;
        let pathName = '';
        try {
            pathName = decodeURIComponent(new URL(item.url).pathname.split('/').filter(Boolean).pop() || '');
        } catch (_) {
            pathName = '';
        }

        const generic = !pathName || !/\.[a-z0-9]{2,6}$/i.test(pathName) || /^(?:index|master|playlist|manifest)(?:\.|$)/i.test(pathName);
        if (!generic) return sanitizeFilename(pathName, 'media');

        const base = sanitizeFilename(item.pageTitle || 'video', 'video');
        const quality = item.quality ? `_${sanitizeFilename(item.quality, '')}` : '';
        return `${base}${quality}.${extensionForItem(item)}`;
    }

    function extensionForItem(item) {
        const extension = extensionFromUrl(item.url);
        if (item.kind === 'hls') return 'm3u8';
        if (item.kind === 'dash') return 'mpd';
        if (extension && (MEDIA_EXTENSIONS.has(extension) || AUDIO_EXTENSIONS.has(extension))) return extension;
        if (item.kind === 'audio') return mimeToExtension(item.mime) || 'm4a';
        return mimeToExtension(item.mime) || 'mp4';
    }

    function mimeToExtension(mime) {
        const map = {
            'video/mp4': 'mp4',
            'video/webm': 'webm',
            'video/quicktime': 'mov',
            'audio/mpeg': 'mp3',
            'audio/mp4': 'm4a',
            'audio/aac': 'aac',
            'audio/ogg': 'ogg'
        };
        return map[normalizeMime(mime)] || '';
    }

    function sanitizeFilename(value, fallback = 'video') {
        const clean = String(value || '')
            .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
            .replace(/[. ]+$/g, '')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 150);
        return clean || fallback;
    }

    function compactUrl(value) {
        try {
            const url = new URL(value);
            const visible = `${url.hostname}${url.pathname}${url.search}`;
            return visible.length > 180 ? `${visible.slice(0, 176)}…` : visible;
        } catch (_) {
            return value;
        }
    }

    function formatBytes(value) {
        const bytes = Number(value);
        if (!Number.isFinite(bytes) || bytes <= 0) return '';
        const units = ['B', 'KB', 'MB', 'GB'];
        let amount = bytes;
        let unit = 0;
        while (amount >= 1024 && unit < units.length - 1) {
            amount /= 1024;
            unit += 1;
        }
        return `${amount >= 10 || unit === 0 ? amount.toFixed(0) : amount.toFixed(1)} ${units[unit]}`;
    }

    function formatDuration(seconds) {
        const total = Math.round(Number(seconds));
        if (!Number.isFinite(total) || total <= 0) return '';
        const hours = Math.floor(total / 3600);
        const minutes = Math.floor((total % 3600) / 60);
        const remaining = total % 60;
        return hours
            ? `${hours}:${String(minutes).padStart(2, '0')}:${String(remaining).padStart(2, '0')}`
            : `${minutes}:${String(remaining).padStart(2, '0')}`;
    }

    function formatBitrate(value) {
        const bitrate = Number(value);
        if (!Number.isFinite(bitrate) || bitrate <= 0) return '';
        return bitrate >= 1_000_000 ? `${(bitrate / 1_000_000).toFixed(1)} Mbps` : `${Math.round(bitrate / 1000)} Kbps`;
    }

    function hlsDownloadProgressLabel(item) {
        if (item.downloadState === 'preparing') return '准备下载…';
        if (item.downloadState === 'saving') return '正在保存…';
        if (item.downloadState === 'cancelling') return '正在取消…';
        const size = item.downloadBytes ? ` · ${formatBytes(item.downloadBytes)}` : '';
        return `下载 ${Math.max(0, Math.min(100, Number(item.downloadProgress) || 0))}%${size}`;
    }

    async function downloadHlsVideo(item) {
        if (hlsDownloadTasks.has(item.url)) return;

        let plan;
        try {
            plan = createHlsDownloadPlan(item);
        } catch (error) {
            showToast(error.message || '该清单暂不支持直接下载');
            return;
        }

        releasePreparedDownload(item);
        const outputName = hlsVideoFilename(item, plan.extension);
        const pickerAttempt = startSaveFilePicker(outputName, plan);
        const controller = new AbortController();
        hlsDownloadTasks.set(item.url, controller);
        item.downloadState = 'preparing';
        item.downloadProgress = 0;
        item.downloadBytes = 0;
        item.downloadMessage = pickerAttempt.promise
            ? '请选择视频保存位置。'
            : '未能打开系统保存窗口，正在合并视频；完成后将调用浏览器下载。';
        scheduleRender(false);

        let writable = null;
        let opfs = null;
        try {
            let fileHandle = null;
            if (pickerAttempt.promise) {
                try {
                    fileHandle = await pickerAttempt.promise;
                } catch (error) {
                    if (isAbortError(error)) throw error;
                    item.downloadMessage = `系统保存窗口不可用（${cleanShortText(error.message || error.name || '调用失败', 80)}），正在改用浏览器下载。`;
                    showToast(item.downloadMessage);
                }
            } else if (pickerAttempt.error) {
                console.debug('[视频嗅探] 文件选择器调用失败', pickerAttempt.error);
                showToast(item.downloadMessage);
            }

            if (controller.signal.aborted) throw createAbortError();
            if (fileHandle) writable = await fileHandle.createWritable();

            if (!writable) {
                opfs = await getOpfsWritable();
                writable = opfs?.writable;
            }
            if (controller.signal.aborted) throw createAbortError();
            item.downloadState = 'downloading';
            item.downloadMessage = writable
                ? (opfs ? '正在下载并写入临时文件（OPFS），请勿关闭页面。' : '正在下载并写入所选文件，请勿关闭页面。')
                : '正在下载并合并分片，完成后将弹出浏览器下载。';
            scheduleRender(false);
            const chunks = [];
            let totalBytes = 0;
            let lastUpdate = 0;
            await streamHlsParts(plan.parts, controller.signal, async (buffer, completed) => {
                totalBytes += buffer.byteLength;
                if (!writable && totalBytes > MAX_MEMORY_DOWNLOAD_BYTES) {
                    throw new Error('视频超过 512 MB，请使用支持流式写盘的浏览器或 FFmpeg');
                }
                if (writable) await writable.write(buffer);
                else chunks.push(buffer);
                if (Date.now() - lastUpdate >= 200) {
                    lastUpdate = Date.now();
                    item.downloadProgress = Math.round(completed * 100 / plan.parts.length);
                    item.downloadBytes = totalBytes;
                    scheduleRender(false);
                    await yieldToMain();
                }
            });
            if (controller.signal.aborted) throw createAbortError();
            item.downloadState = 'saving';
            scheduleRender(false);
            if (writable) {
                await writable.close();
                writable = null;
                if (opfs) {
                    const file = await opfs.handle.getFile();
                    if (controller.signal.aborted) throw createAbortError();
                    item.removeTemp = opfs.remove;
                    prepareBrowserDownload(item, file.slice(0, file.size, plan.mime), outputName);
                    opfs = null;
                } else {
                    item.readyDownloadName = outputName;
                    item.downloadMessage = `视频已保存，共 ${plan.segmentCount} 个分片。`;
                }
            } else {
                prepareBrowserDownload(item, new Blob(chunks, { type: plan.mime }), outputName);
            }
            item.mediaSize = totalBytes;
            showToast(item.downloadMessage);
        } catch (error) {
            controller.abort();
            if (writable) {
                try {
                    await writable.abort();
                } catch (_) {
                    // The writer may already be closed by the browser.
                }
            }
            if (isAbortError(error)) item.downloadMessage = '视频下载已取消。';
            else item.downloadMessage = `视频下载失败：${cleanShortText(error.message || '未知错误', 120)}`;
            showToast(item.downloadMessage);
        } finally {
            if (opfs) await opfs.remove();
            if (hlsDownloadTasks.get(item.url) === controller) hlsDownloadTasks.delete(item.url);
            item.downloadState = '';
            item.downloadProgress = 0;
            item.downloadBytes = 0;
            scheduleRender(false);
        }
    }

    function cancelHlsDownload(item) {
        const controller = hlsDownloadTasks.get(item.url);
        if (!controller) return;
        item.downloadState = 'cancelling';
        scheduleRender(false);
        controller.abort();
    }

    function hlsVideoFilename(item, extension) {
        const base = displayFilename(item).replace(/\.(?:m3u8|mpd)$/i, '');
        return `${sanitizeFilename(base, 'video')}.${extension}`;
    }

    function startSaveFilePicker(outputName, plan) {
        const pageWindow = typeof unsafeWindow === 'object' ? unsafeWindow : window;
        let receiver = pageWindow;
        let picker = pageWindow.showSaveFilePicker;
        if (typeof picker !== 'function' && typeof window.showSaveFilePicker === 'function') {
            receiver = window;
            picker = window.showSaveFilePicker;
        }
        if (typeof picker !== 'function') return { promise: null, error: null };

        const options = {
            id: 'video-resource-sniffer',
            startIn: 'downloads',
            suggestedName: outputName,
            types: [{
                description: plan.extension === 'ts' ? 'MPEG-TS 视频' : '视频文件',
                accept: { [plan.mime]: [`.${plan.extension}`] }
            }]
        };
        try {
            return { promise: Promise.resolve(Reflect.apply(picker, receiver, [options])), error: null };
        } catch (error) {
            return { promise: null, error };
        }
    }

    function prepareBrowserDownload(item, blob, outputName) {
        const blobUrl = URL.createObjectURL(blob);
        item.readyDownloadUrl = blobUrl;
        item.readyDownloadName = outputName;
        item.readyDownloadBlob = blob;
        item.downloadMessage = '视频已合并完成！可点击“保存视频”或“在线播放”。';
        scheduleRender(false);

        const userAgent = typeof navigator !== 'undefined' ? navigator.userAgent : '';
        const isViaLike = /Via|Quark|UCBrowser|QQBrowser|MiuiBrowser/i.test(userAgent);
        if (isViaLike) {
            console.debug('[视频嗅探] 检测到 Via/Quark 等移动端浏览器，等待用户选择保存或在线播放');
            item.downloadMessage = '视频已合并完成！请点击“保存视频”或“在线播放”直接观看。';
            scheduleRender(false);
            showToast('视频已合并，可保存或直接播放');
            return;
        }

        savePreparedVideo(item, true);
    }

    async function savePreparedVideo(item, automatic = false) {
        if (!item.readyDownloadUrl) return;
        const userAgent = typeof navigator !== 'undefined' ? navigator.userAgent : '';
        const isViaLike = /Via|Quark|UCBrowser|QQBrowser|MiuiBrowser/i.test(userAgent);

        if (isViaLike) {
            const shareResult = await sharePreparedVideo(item);
            if (shareResult === 'shared') {
                item.downloadMessage = '已打开系统保存/分享面板，请选择保存位置或应用。';
                scheduleRender(false);
                showToast(item.downloadMessage);
                return;
            }
            if (shareResult === 'cancelled') {
                item.downloadMessage = '已取消保存。';
                scheduleRender(false);
                showToast(item.downloadMessage);
                return;
            }
        }

        // 尝试通过标准 HTML5 锚点触发下载
        try {
            triggerAnchorDownload(item.readyDownloadUrl, item.readyDownloadName || 'video.ts');
        } catch (error) {
            console.debug('[视频嗅探] 锚点下载触发失败', error);
        }

        if (isViaLike) {
            item.downloadMessage = '当前浏览器不支持直接保存 Blob 文件时，推荐使用系统分享保存；若仍卡在 0B，请改用「1DM 外部下载」或「▶ 在线播放」。';
            scheduleRender(false);
            showToast('若下载卡在 0B，请改用系统分享、1DM 或在线播放');
            return;
        }

        item.downloadMessage = automatic
            ? '已调用浏览器下载；若未弹出，请点击“保存视频”。'
            : '已再次调用浏览器下载。';
        scheduleRender(false);
        showToast(item.downloadMessage);
    }

    function releasePreparedDownload(item) {
        if (item?.readyDownloadUrl) URL.revokeObjectURL(item.readyDownloadUrl);
        if (!item) return;
        item.removeTemp?.();
        item.removeTemp = null;
        item.readyDownloadUrl = '';
        item.readyDownloadName = '';
        item.readyDownloadBlob = null;
    }

    async function sharePreparedVideo(item) {
        try {
            if (!item?.readyDownloadBlob || typeof navigator === 'undefined' || typeof File === 'undefined') return 'unsupported';
            if (typeof navigator.share !== 'function') return 'unsupported';
            const blob = item.readyDownloadBlob;
            const file = new File([blob], item.readyDownloadName || 'video.ts', {
                type: blob.type || 'application/octet-stream'
            });
            if (typeof navigator.canShare === 'function' && !navigator.canShare({ files: [file] })) return 'unsupported';
            await navigator.share({
                files: [file],
                title: item.readyDownloadName || displayFilename(item),
                text: '导出已合并的视频文件'
            });
            return 'shared';
        } catch (error) {
            if (isAbortError(error) || error?.name === 'AbortError') return 'cancelled';
            console.debug('[视频嗅探] 系统分享保存失败', error);
            return 'unsupported';
        }
    }

    async function getOpfsWritable() {
        if (!navigator.storage?.getDirectory) return null;
        let remove;
        try {
            const root = await navigator.storage.getDirectory();
            const name = `__sniffer_${Date.now()}_${Math.random().toString(36).slice(2)}`;
            const handle = await root.getFileHandle(name, { create: true });
            remove = () => root.removeEntry(name).catch(() => {});
            return { handle, writable: await handle.createWritable(), remove };
        } catch (_) {
            await remove?.();
            return null;
        }
    }

    async function streamHlsParts(parts, signal, write) {
        const keys = new Map();
        const pending = [];
        let next = 0;
        // Bound both in-flight requests and out-of-order buffers behind a slow part.
        function fill() {
            while (next < parts.length && pending.length < 4 && !signal.aborted) {
                pending.push(requestHlsPart(parts[next++], keys, signal)
                    .then(buffer => ({ buffer }), error => ({ error })));
            }
        }
        fill();
        for (let i = 0; i < parts.length; i++) {
            if (signal.aborted) throw createAbortError();
            const result = await pending.shift();
            if (result.error) throw result.error;
            if (signal.aborted) throw createAbortError();
            fill();
            await write(result.buffer, i + 1);
        }
    }

    async function requestHlsPart(part, keys, signal) {

        let lastError = null;
        for (let attempt = 1; attempt <= 3; attempt += 1) {
            if (signal.aborted) throw createAbortError();
            try {
                let buffer = await requestMedia(part.url, part.range, signal);
                if (part.keyMethod === 'AES-128' && part.keyUri) {
                    const key = await fetchAesKey(part.keyUri, keys, signal);
                    const iv = parseAesIv(part.keyIv, part.seq || 0);
                    buffer = await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, key, buffer);
                }
                return part.init || part.range ? buffer : unwrapImageSegment(buffer);
            } catch (error) {
                if (isAbortError(error) || error instanceof RangeError ||
                    (error.status >= 400 && error.status < 500 && ![408, 429].includes(error.status))) throw error;
                lastError = error;
                if (attempt < 3) await waitWithSignal(300 * attempt, signal);
            }
        }
        throw lastError || new Error('分片下载失败');
    }

    async function toArrayBuffer(value) {
        if (Object.prototype.toString.call(value) === '[object ArrayBuffer]') return value;
        if (ArrayBuffer.isView(value)) return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
        if (value && typeof value.arrayBuffer === 'function') return value.arrayBuffer();
        throw new Error('无法读取分片二进制数据');
    }

    function unwrapImageSegment(buffer) {
        if (buffer.byteLength < 188) return buffer;
        const bytes = new Uint8Array(buffer);
        const isPng = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47;
        const isGif = bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38;
        const isJpg = bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF;
        const isBmp = bytes[0] === 0x42 && bytes[1] === 0x4D;
        // Never scan arbitrary fMP4 payloads for coincidental TS sync bytes.
        if (!isPng && !isGif && !isJpg && !isBmp) return buffer;
        for (let i = 4; i <= bytes.length - 188; i++) {
            if (bytes[i] !== 0x47 || (bytes.length - i) % 188 !== 0) continue;
            if (i + 188 < bytes.length && bytes[i + 188] !== 0x47) continue;
            if (i + 376 < bytes.length && bytes[i + 376] !== 0x47) continue;
            if (i + 188 === bytes.length && !((isGif && bytes[i - 1] === 0x3b) ||
                (isPng && bytes[i - 8] === 0x49 && bytes[i - 7] === 0x45 &&
                    bytes[i - 6] === 0x4e && bytes[i - 5] === 0x44))) continue;
            return buffer.slice(i);
        }
        return buffer;
    }

    function parseAesIv(ivString, seq) {
        if (ivString) {
            let hex = String(ivString).trim().replace(/^0x/i, '');
            if (!/^[0-9a-f]{1,32}$/i.test(hex)) throw new RangeError('无效的 AES IV');
            if (hex.length % 2 === 1) hex = '0' + hex;
            hex = hex.padStart(32, '0').slice(-32);
            const bytes = new Uint8Array(16);
            for (let i = 0; i < 16; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
            return bytes;
        }
        const bytes = new Uint8Array(16);
        const view = new DataView(bytes.buffer);
        // HLS 规范：未提供 IV 时使用段序号的大端 128 位
        view.setUint32(12, seq >>> 0, false);
        if (seq > 0xFFFFFFFF) view.setUint32(8, Math.floor(seq / 0x100000000) >>> 0, false);
        return bytes;
    }

    function fetchAesKey(uri, keys, signal) {
        if (keys.has(uri)) return keys.get(uri);
        if (!globalThis.crypto?.subtle) throw new Error('当前环境不支持 AES 解密');
        const pending = requestMedia(uri, '', signal).then(buffer => {
            if (buffer.byteLength !== 16) throw new RangeError('AES-128 密钥必须为 16 字节');
            return crypto.subtle.importKey('raw', buffer, 'AES-CBC', false, ['decrypt']);
        }).catch(error => {
            if (keys.get(uri) === pending) keys.delete(uri);
            throw error;
        });
        keys.set(uri, pending);
        if (keys.size > 20) keys.delete(keys.keys().next().value);
        return pending;
    }

    function waitWithSignal(milliseconds, signal) {
        return new Promise((resolve, reject) => {
            if (signal.aborted) {
                reject(createAbortError());
                return;
            }
            const timer = window.setTimeout(() => {
                signal.removeEventListener('abort', abortWait);
                resolve();
            }, milliseconds);
            const abortWait = () => {
                clearTimeout(timer);
                reject(createAbortError());
            };
            signal.addEventListener('abort', abortWait, { once: true });
        });
    }

    function createAbortError() {
        const error = new Error('操作已取消');
        error.name = 'AbortError';
        return error;
    }

    function isAbortError(error) {
        return error?.name === 'AbortError';
    }

    function createTimeoutError(message) {
        const error = new Error(message || '操作超时');
        error.name = 'TimeoutError';
        return error;
    }

    function isTimeoutError(error) {
        return error?.name === 'TimeoutError';
    }

    async function yieldToMain() {
        if (globalThis.scheduler && typeof globalThis.scheduler.yield === 'function') {
            await globalThis.scheduler.yield();
            return;
        }
        await new Promise((resolve) => window.setTimeout(resolve, 0));
    }

    function awaitWithAbort(promise, signal) {
        return awaitWithTimeout(promise, signal, 0);
    }

    function awaitWithTimeout(promise, signal, timeoutMs, timeoutMessage) {
        if (signal?.aborted) {
            Promise.resolve(promise).catch(() => {});
            return Promise.reject(createAbortError());
        }
        const bounded = Number.isFinite(timeoutMs) && timeoutMs > 0;
        if (!signal && !bounded) return promise;
        return new Promise((resolve, reject) => {
            let settled = false;
            let timer = 0;
            const cleanup = () => {
                if (timer) window.clearTimeout(timer);
                signal?.removeEventListener('abort', onAbort);
            };
            const finish = (fn, value) => {
                if (settled) return;
                settled = true;
                cleanup();
                fn(value);
            };
            const onAbort = () => finish(reject, createAbortError());
            if (signal) signal.addEventListener('abort', onAbort, { once: true });
            if (bounded) {
                timer = window.setTimeout(() => finish(reject, createTimeoutError(timeoutMessage)), timeoutMs);
            }
            Promise.resolve(promise).then(
                value => finish(resolve, value),
                error => finish(reject, error)
            );
        });
    }

    function downloadResource(item) {
        if (item.drm) {
            showToast('不支持下载 DRM/受保护媒体');
            return;
        }

        if ((item.kind === 'hls' || item.kind === 'dash') && item.manifestText) {
            const blob = new Blob([item.manifestText], { type: item.mime || 'text/plain;charset=utf-8' });
            const blobUrl = URL.createObjectURL(blob);
            triggerAnchorDownload(blobUrl, displayFilename(item));
            window.setTimeout(() => URL.revokeObjectURL(blobUrl), 30000);
            showToast('清单文件已保存；合并为视频可使用 FFmpeg 或 N_m3u8DL-RE');
            return;
        }

        // 仅对非 blob 的真实 http/https 直链使用 GM_download
        if (typeof GM_download === 'function' && /^https?:\/\//i.test(item.url)) {
            try {
                const ref = safeReferrer(item);
                const options = {
                    url: item.url,
                    name: displayFilename(item),
                    saveAs: true,
                    headers: ref ? { Referer: ref } : undefined,
                    onload: () => showToast('下载已完成'),
                    onerror: (error) => {
                        showToast(`下载失败：${cleanShortText(error?.error || error?.details || '请尝试打开资源', 100)}`);
                    },
                    ontimeout: () => showToast('下载超时')
                };
                const result = GM_download(options);
                if (result && typeof result.catch === 'function') {
                    result.catch(() => openResource(item));
                }
                showToast('已提交下载任务');
                return;
            } catch (error) {
                console.debug('[视频嗅探] GM_download 失败，改用浏览器打开', error);
            }
        }

        triggerAnchorDownload(item.url, displayFilename(item));
        showToast('已交给浏览器处理；跨域资源可能会在新标签页打开');
    }

    function triggerAnchorDownload(url, filename) {
        try {
            const anchor = document.createElement('a');
            anchor.href = url;
            anchor.download = filename;
            anchor.rel = 'noopener';
            anchor.style.display = 'none';
            // 必须在用户手势上下文中触发
            document.documentElement.append(anchor);
            const evt = new MouseEvent('click', { bubbles: true, cancelable: true, view: window });
            const dispatched = anchor.dispatchEvent(evt);
            if (!dispatched) anchor.click();
            // 延迟移除，避免某些 WebView 在 click 后立即移除导致下载中断
            window.setTimeout(() => anchor.remove(), 1000);
        } catch (error) {
            console.debug('[视频嗅探] triggerAnchorDownload 异常', error);
            throw error;
        }
    }

    function getPlayerViewportSize() {
        const vv = window.visualViewport;
        const widths = [
            window.innerWidth,
            document.documentElement?.clientWidth,
            vv?.width
        ].filter(value => Number.isFinite(value) && value > 0);
        const heights = [
            window.innerHeight,
            document.documentElement?.clientHeight,
            vv?.height
        ].filter(value => Number.isFinite(value) && value > 0);
        return {
            width: widths.length ? Math.min(...widths) : 360,
            height: heights.length ? Math.min(...heights) : 640
        };
    }

    function computePlayerLayout({
        viewportWidth,
        viewportHeight,
        videoWidth = 0,
        videoHeight = 0,
        headerHeight = 57,
        borderX = 2,
        borderY = 2,
        mode = 'contain'
    }) {
        const vpW = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 360;
        const vpH = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 640;
        const bX = Number.isFinite(borderX) && borderX >= 0 ? borderX : 2;
        const bY = Number.isFinite(borderY) && borderY >= 0 ? borderY : 2;
        const bXCeil = Math.ceil(bX);
        const bYCeil = Math.ceil(bY);
        const hdrH = Number.isFinite(headerHeight) && headerHeight > 0 ? Math.ceil(headerHeight) : 57;
        const marginX = vpW > 200 ? 24 : 8;
        const marginY = vpH > 200 ? 24 : 8;
        const maxDialogW = Math.max(1, Math.min(860, Math.floor(vpW - marginX)));
        const maxDialogH = Math.max(1, Math.floor(vpH - marginY));
        const maxVideoW = Math.max(1, maxDialogW - bXCeil);
        const maxVideoH = Math.max(1, maxDialogH - bYCeil - hdrH);
        const ratio = (Number.isFinite(videoWidth) && videoWidth > 0 && Number.isFinite(videoHeight) && videoHeight > 0)
            ? videoWidth / videoHeight
            : (16 / 9);
        const fitMode = mode === 'cover' ? 'cover' : 'contain';

        let videoW;
        let videoH;
        if (fitMode === 'cover') {
            videoW = maxVideoW;
            videoH = maxVideoH;
        } else if (maxVideoW / maxVideoH > ratio) {
            videoH = maxVideoH;
            videoW = Math.max(1, Math.min(maxVideoW, Math.floor(videoH * ratio)));
        } else {
            videoW = maxVideoW;
            const exactH = videoW / ratio;
            const ceiledH = Math.ceil(exactH);
            if (ceiledH <= maxVideoH) {
                videoH = Math.max(1, ceiledH);
            } else {
                videoH = maxVideoH;
                videoW = Math.max(1, Math.min(maxVideoW, Math.floor(videoH * ratio)));
            }
        }

        const dialogW = Math.min(maxDialogW, Number((videoW + bX).toFixed(3)));
        const dialogH = Math.min(maxDialogH, Number((hdrH + videoH + bY).toFixed(3)));
        return {
            fitMode,
            ratio,
            maxDialogW,
            maxDialogH,
            dialogW,
            dialogH,
            videoW,
            videoH
        };
    }

    function openVideoPlayerModal(item, overrideUrl = '') {
        if (!IS_TOP_FRAME || !ui) return;
        const playUrl = overrideUrl || item.readyDownloadUrl || item.url;
        if (!playUrl) return;

        ui.closePlayer?.();
        const playerDialog = createElement('dialog', 'vrd-player-dialog');
        playerDialog.setAttribute('closedby', 'any');
        playerDialog.setAttribute('aria-label', '视频在线播放');
        playerDialog.dataset.fitMode = 'contain';

        const panel = createElement('div', 'vrd-player-panel');
        const header = createElement('div', 'vrd-player-header');
        const title = createElement('h3', 'vrd-player-title', displayFilename(item));
        const controls = createElement('div', 'vrd-player-controls');
        const modeBtn = createElement('button', 'vrd-player-mode-button', '原始比例');
        modeBtn.type = 'button';
        modeBtn.setAttribute('aria-pressed', 'false');
        modeBtn.setAttribute('aria-label', '切换预览画面模式：当前原始比例');
        modeBtn.title = '切换为填充画面（居中裁切以铺满预览区域）';
        const closeBtn = createElement('button', 'vrd-icon-button', '×');
        closeBtn.type = 'button';
        closeBtn.setAttribute('aria-label', '关闭播放器');
        controls.append(modeBtn, closeBtn);
        header.append(title, controls);

        const wrap = createElement('div', 'vrd-player-wrap');
        const video = document.createElement('video');
        video.className = 'vrd-player-video';
        video.dataset.fitMode = 'contain';
        let fitMode = 'contain';

        const applyPlayerLayout = () => {
            const { width: viewportWidth, height: viewportHeight } = getPlayerViewportSize();
            const cs = typeof getComputedStyle === 'function' ? getComputedStyle(playerDialog) : null;
            const borderX = cs
                ? (parseFloat(cs.borderLeftWidth) || 0) + (parseFloat(cs.borderRightWidth) || 0)
                : 2;
            const borderY = cs
                ? (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0)
                : 2;
            const measuredHeaderH = header.getBoundingClientRect?.().height || 0;
            const headerHeight = measuredHeaderH > 0 ? measuredHeaderH : 57;
            const layout = computePlayerLayout({
                viewportWidth,
                viewportHeight,
                videoWidth: video.videoWidth || 0,
                videoHeight: video.videoHeight || 0,
                headerHeight,
                borderX,
                borderY,
                mode: fitMode
            });
            playerDialog.dataset.fitMode = layout.fitMode;
            video.dataset.fitMode = layout.fitMode;
            playerDialog.style.width = `${layout.dialogW}px`;
            playerDialog.style.maxWidth = `${layout.dialogW}px`;
            playerDialog.style.maxHeight = `${layout.maxDialogH}px`;
            wrap.style.width = `${layout.videoW}px`;
            wrap.style.height = `${layout.videoH}px`;
            video.style.width = `${layout.videoW}px`;
            video.style.height = `${layout.videoH}px`;
            video.style.maxHeight = `${layout.videoH}px`;
            video.style.objectFit = layout.fitMode;
        };

        const toggleFitMode = () => {
            fitMode = fitMode === 'contain' ? 'cover' : 'contain';
            const isCover = fitMode === 'cover';
            modeBtn.textContent = isCover ? '填充画面' : '原始比例';
            modeBtn.setAttribute('aria-pressed', String(isCover));
            modeBtn.setAttribute('aria-label', isCover ? '切换预览画面模式：当前填充画面' : '切换预览画面模式：当前原始比例');
            modeBtn.title = isCover ? '切换为原始比例（完整无裁切贴合）' : '切换为填充画面（居中裁切以铺满预览区域）';
            applyPlayerLayout();
            showToast(isCover ? '预览：填充画面（铺满区域，不修改下载文件）' : '预览：原始比例（无裁切贴合）');
        };
        modeBtn.addEventListener('click', toggleFitMode);

        const vv = window.visualViewport;
        video.addEventListener('loadedmetadata', applyPlayerLayout);
        video.addEventListener('loadeddata', applyPlayerLayout);
        video.addEventListener('canplay', applyPlayerLayout);
        video.addEventListener('resize', applyPlayerLayout);
        window.addEventListener('resize', applyPlayerLayout, { passive: true });
        window.addEventListener('orientationchange', applyPlayerLayout, { passive: true });
        vv?.addEventListener('resize', applyPlayerLayout, { passive: true });

        video.controls = true;
        video.autoplay = true;
        video.playsInline = true;
        video.setAttribute('webkit-playsinline', 'true');
        video.setAttribute('x5-playsinline', 'true');
        video.setAttribute('x5-video-player-type', 'h5');

        const isM3u8 = item.kind === 'hls' && playUrl === item.url;
        let hls;
        const HlsClass = (typeof unsafeWindow !== 'undefined' && unsafeWindow.Hls) || window.Hls;
        if (isM3u8 && !video.canPlayType('application/vnd.apple.mpegurl') && HlsClass && HlsClass.isSupported && HlsClass.isSupported()) {
            hls = new HlsClass();
            hls.loadSource(playUrl);
            hls.attachMedia(video);
            if (HlsClass.Events?.MANIFEST_PARSED) {
                hls.on(HlsClass.Events.MANIFEST_PARSED, () => { video.play().catch(() => {}); });
            }
            if (HlsClass.Events?.ERROR) {
                hls.on(HlsClass.Events.ERROR, (_event, data) => {
                    if (!data?.fatal) return;
                    showToast('在线播放失败，请尝试打开原链接或使用 1DM');
                });
            }
        } else {
            video.src = playUrl;
            video.play().catch(() => {});
        }

        wrap.append(video);
        panel.append(header, wrap);
        playerDialog.append(panel);
        installDialogLightDismiss(playerDialog);

        const closePlayer = () => {
            if (ui.closePlayer !== closePlayer) return;
            ui.closePlayer = null;
            video.removeEventListener('loadedmetadata', applyPlayerLayout);
            video.removeEventListener('loadeddata', applyPlayerLayout);
            video.removeEventListener('canplay', applyPlayerLayout);
            video.removeEventListener('resize', applyPlayerLayout);
            window.removeEventListener('resize', applyPlayerLayout);
            window.removeEventListener('orientationchange', applyPlayerLayout);
            vv?.removeEventListener('resize', applyPlayerLayout);
            hls?.destroy();
            video.pause();
            video.removeAttribute('src');
            video.load();
            playerDialog.close?.();
            playerDialog.remove();
        };
        ui.closePlayer = closePlayer;
        closeBtn.addEventListener('click', closePlayer);
        playerDialog.addEventListener('close', closePlayer);

        ui.shadow.append(playerDialog);
        if (typeof playerDialog.showModal === 'function') {
            playerDialog.showModal();
        } else {
            playerDialog.dataset.fallbackModal = 'true';
            playerDialog.setAttribute('open', '');
        }
        applyPlayerLayout();
        showToast('正在播放视频');
    }

    function openInExternalDownloader(item) {
        if (!item || !item.url) return;
        const url = item.url;
        
        let dmUrl = `1dm://${url.replace(/^https?:\/\//, '')}`;
        const ref = safeReferrer(item);
        if (ref) {
            dmUrl += (dmUrl.includes('?') ? '&' : '?') + `header_Referer=${encodeURIComponent(ref)}`;
        }

        const scheme = url.startsWith('https') ? 'https' : 'http';
        const rawNoProto = url.replace(/^https?:\/\//, '');
        const intentUrl = `intent://${rawNoProto}#Intent;scheme=${scheme};type=video/*;action=android.intent.action.VIEW;end`;

        copyText(url, '已复制媒体直链；正在尝试唤起 1DM / 外部下载器…');

        try {
            const a = document.createElement('a');
            a.href = dmUrl;
            document.documentElement.append(a);
            a.click();
            window.setTimeout(() => a.remove(), 1000);
        } catch (_) {
            try {
                const a = document.createElement('a');
                a.href = intentUrl;
                document.documentElement.append(a);
                a.click();
                window.setTimeout(() => a.remove(), 1000);
            } catch (__) {}
        }
    }

    function createNm3u8Command(item) {
        const outputBase = sanitizeFilename(displayFilename(item).replace(/\.(?:m3u8|mpd)$/i, ''), 'video');
        const ref = safeReferrer(item);
        const referer = ref ? ` --header "Referer: ${ref}"` : '';
        return `N_m3u8DL-RE ${quoteCommandArgument(item.url)}${referer} --save-name ${quoteCommandArgument(outputBase)}`;
    }

    function openResource(item) {
        const anchor = document.createElement('a');
        anchor.href = item.url;
        anchor.target = '_blank';
        anchor.rel = 'noopener noreferrer';
        anchor.style.display = 'none';
        document.documentElement.append(anchor);
        anchor.click();
        anchor.remove();
    }

    function releasePreparedProcessedDownload(item) {
        if (item?.readyProcessedUrl) URL.revokeObjectURL(item.readyProcessedUrl);
        if (!item) return;
        item.readyProcessedUrl = '';
        item.readyProcessedName = '';
        item.readyProcessedBlob = null;
    }

    function processStateLabel(item) {
        if (item.processState === 'fetching') return '读取视频中…';
        if (item.processState === 'detecting') return '检测黑边中…';
        if (item.processState === 'encoding-mp4') return '编码 MP4 中…';
        if (item.processState === 'encoding-gif') return '生成 GIF 中…';
        if (item.processState === 'cancelling') return '正在取消…';
        return '处理中…';
    }

    function canProcessMp4InBrowser(item) {
        if (!item || item.drm || item.live || item.downloadState || item.processState) return false;
        if (item.kind === 'video' && extensionForItem(item) === 'mp4') return true;
        if (item.kind === 'hls' && !item.sources.has('HLS 音轨') && !item.sources.has('HLS I-Frame')
            && item.readyDownloadBlob && /\.mp4$/i.test(item.readyDownloadName)) return true;
        return false;
    }

    function canExportGifInBrowser(item) {
        if (!canProcessMp4InBrowser(item)) return false;
        if (item.twitterGif) return true;
        return Number.isFinite(item.duration) && item.duration > 0 && item.duration <= 20;
    }

    function processedOutputFilename(item, mode, cropped) {
        const baseName = (item.kind === 'hls' && item.readyDownloadName ? item.readyDownloadName : displayFilename(item))
            .replace(/\.(?:mp4|m4v|mov|m3u8|mpd)$/i, '');
        const cleanBase = sanitizeFilename(baseName, 'video');
        if (mode === 'gif') return `${cleanBase}.gif`;
        return cropped ? `${cleanBase}-trimmed.mp4` : `${cleanBase}-untrimmed.mp4`;
    }

    function cancelMediaExport(item) {
        const controller = mediaExportTasks.get(item.url);
        if (!controller) return;
        item.processState = 'cancelling';
        scheduleRender(false);
        controller.abort();
    }

    function reducePositiveRatio(num, den) {
        const a = Math.round(num);
        const b = Math.round(den);
        if (!Number.isFinite(a) || !Number.isFinite(b) || a <= 0 || b <= 0) return [1, 1];
        let x = a;
        let y = b;
        while (y !== 0) {
            const t = x % y;
            x = y;
            y = t;
        }
        return [Math.max(1, Math.round(a / x)), Math.max(1, Math.round(b / x))];
    }

    function readMp4U32(view, offset) {
        return view.getUint32(offset, false);
    }

    function readMp4U16(view, offset) {
        return view.getUint16(offset, false);
    }

    function readMp4Type(bytes, offset) {
        return String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
    }

    function listMp4Boxes(bytes, view, start, end, budget = { remaining: MAX_MP4_BOXES }) {
        const list = [];
        let pos = start;
        while (pos + 8 <= end) {
            if (budget.remaining <= 0) throw new Error('MP4 box 数量过多');
            budget.remaining--;
            let size = readMp4U32(view, pos);
            const type = readMp4Type(bytes, pos + 4);
            let head = 8;
            if (size === 1) {
                if (pos + 16 > end) break;
                size = readMp4U32(view, pos + 8) * 4294967296 + readMp4U32(view, pos + 12);
                head = 16;
            } else if (size === 0) {
                size = end - pos;
            }
            if (size < head || pos + size > end) break;
            list.push({ type, start: pos, dataStart: pos + head, end: pos + size, size });
            pos += size;
        }
        return list;
    }

    function requireMp4Range(bytes, start, length, end, label) {
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(length)
            || start < 0 || length < 0 || start + length > end || end > bytes.length) {
            throw new Error(`MP4 ${label} 数据不完整`);
        }
    }

    function readMp4EntryCount(bytes, view, box, entrySize, label) {
        requireMp4Range(bytes, box.dataStart, 8, box.end, label);
        const count = readMp4U32(view, box.dataStart + 4);
        if (count > MAX_MP4_SAMPLES) throw new Error(`MP4 ${label} 条目过多`);
        requireMp4Range(bytes, box.dataStart + 8, count * entrySize, box.end, label);
        return count;
    }

    function parseMp4Tracks(arrayBuffer, {
        maxSamples = MAX_MP4_SAMPLES,
        maxVideoSamples = maxSamples,
        includeAudio = true
    } = {}) {
        const bytes = arrayBuffer instanceof Uint8Array
            ? arrayBuffer
            : new Uint8Array(arrayBuffer);
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const boxBudget = { remaining: MAX_MP4_BOXES };
        const listBoxes = (start, end) => listMp4Boxes(bytes, view, start, end, boxBudget);
        const topBoxes = listBoxes(0, bytes.length);
        const moov = topBoxes.find(box => box.type === 'moov');
        if (!moov) throw new Error('未找到 MP4 元数据（moov）');

        const moovChildren = listBoxes(moov.dataStart, moov.end);
        const mvhd = moovChildren.find(box => box.type === 'mvhd');
        let movieTimescale = 1000;
        if (mvhd && mvhd.dataStart + 16 <= mvhd.end) {
            const ver = bytes[mvhd.dataStart];
            movieTimescale = ver === 1 ? readMp4U32(view, mvhd.dataStart + 20) : readMp4U32(view, mvhd.dataStart + 12);
        }

        // Parse mvex/trex defaults for fragmented MP4 support
        const trexDefaults = new Map();
        const mvex = moovChildren.find(box => box.type === 'mvex');
        if (mvex) {
            for (const trex of listBoxes(mvex.dataStart, mvex.end).filter(b => b.type === 'trex')) {
                if (trex.dataStart + 24 <= trex.end) {
                    const tid = readMp4U32(view, trex.dataStart + 4);
                    trexDefaults.set(tid, {
                        duration: readMp4U32(view, trex.dataStart + 12),
                        size: readMp4U32(view, trex.dataStart + 16),
                        flags: readMp4U32(view, trex.dataStart + 20)
                    });
                }
            }
        }

        const tracks = [];
        const tracksById = new Map();
        let parsedSampleTotal = 0;
        for (const trak of moovChildren.filter(box => box.type === 'trak')) {
            const trakChildren = listBoxes(trak.dataStart, trak.end);
            const tkhd = trakChildren.find(box => box.type === 'tkhd');
            const mdia = trakChildren.find(box => box.type === 'mdia');
            if (!mdia) continue;

            const mdiaChildren = listBoxes(mdia.dataStart, mdia.end);
            const mdhd = mdiaChildren.find(box => box.type === 'mdhd');
            const hdlr = mdiaChildren.find(box => box.type === 'hdlr');
            const minf = mdiaChildren.find(box => box.type === 'minf');
            if (!mdhd || !hdlr || !minf || hdlr.dataStart + 12 > hdlr.end) continue;

            const handler = readMp4Type(bytes, hdlr.dataStart + 8);
            const mdhdVer = bytes[mdhd.dataStart];
            const timescale = mdhdVer === 1 ? readMp4U32(view, mdhd.dataStart + 20) : readMp4U32(view, mdhd.dataStart + 12);
            const duration = mdhdVer === 1
                ? (readMp4U32(view, mdhd.dataStart + 24) * 4294967296 + readMp4U32(view, mdhd.dataStart + 28))
                : readMp4U32(view, mdhd.dataStart + 16);

            let trackId = tracks.length + 1;
            let matrix = null;
            let tkhdWidth = 0;
            let tkhdHeight = 0;
            if (tkhd && tkhd.dataStart + 24 <= tkhd.end) {
                const tkhdVer = bytes[tkhd.dataStart];
                trackId = tkhdVer === 1 ? readMp4U32(view, tkhd.dataStart + 20) : readMp4U32(view, tkhd.dataStart + 12);
                const matrixOffset = tkhd.dataStart + (tkhdVer === 1 ? 52 : 40);
                if (matrixOffset + 36 <= tkhd.end) {
                    matrix = Array.from({ length: 9 }, (_, i) => readMp4U32(view, matrixOffset + i * 4));
                }
                const dimOffset = matrixOffset + 36;
                if (dimOffset + 8 <= tkhd.end) {
                    tkhdWidth = readMp4U32(view, dimOffset) / 65536;
                    tkhdHeight = readMp4U32(view, dimOffset + 4) / 65536;
                }
            }
            const edts = trakChildren.find(box => box.type === 'edts');
            const hasEditList = Boolean(edts && listBoxes(edts.dataStart, edts.end).some(box => box.type === 'elst'));

            const minfChildren = listBoxes(minf.dataStart, minf.end);
            const stbl = minfChildren.find(box => box.type === 'stbl');
            if (!stbl) continue;
            const stblChildren = listBoxes(stbl.dataStart, stbl.end);
            const stsd = stblChildren.find(box => box.type === 'stsd');
            const stts = stblChildren.find(box => box.type === 'stts');
            const ctts = stblChildren.find(box => box.type === 'ctts');
            const stss = stblChildren.find(box => box.type === 'stss');
            const stsc = stblChildren.find(box => box.type === 'stsc');
            const stsz = stblChildren.find(box => box.type === 'stsz');
            const stco = stblChildren.find(box => box.type === 'stco');
            const co64 = stblChildren.find(box => box.type === 'co64');
            if (!stsd || stsd.dataStart + 8 > stsd.end) continue;

            const stsdEntries = listBoxes(stsd.dataStart + 8, stsd.end);
            const sampleEntry = stsdEntries[0];
            if (!sampleEntry) continue;

            const sampleEntryRaw = bytes.slice(sampleEntry.start, sampleEntry.end);
            let width = 0;
            let height = 0;
            let sarWidth = 1;
            let sarHeight = 1;
            let codec = '';
            let description = null;
            if (handler === 'vide' && sampleEntry.dataStart + 78 <= sampleEntry.end) {
                width = readMp4U16(view, sampleEntry.dataStart + 24);
                height = readMp4U16(view, sampleEntry.dataStart + 26);
                const subBoxes = listBoxes(sampleEntry.dataStart + 78, sampleEntry.end);
                const pasp = subBoxes.find(box => box.type === 'pasp');
                let hasPasp = false;
                if (pasp && pasp.dataStart + 8 <= pasp.end) {
                    const hSpacing = readMp4U32(view, pasp.dataStart);
                    const vSpacing = readMp4U32(view, pasp.dataStart + 4);
                    if (hSpacing > 0 && vSpacing > 0) {
                        [sarWidth, sarHeight] = reducePositiveRatio(hSpacing, vSpacing);
                        hasPasp = true;
                    }
                }
                if (!hasPasp && width > 0 && height > 0 && tkhdWidth > 0 && tkhdHeight > 0) {
                    const [tw, th] = reducePositiveRatio(Math.round(tkhdWidth * height), Math.round(tkhdHeight * width));
                    if (Math.abs((tw / th) - 1) > 0.005) {
                        sarWidth = tw;
                        sarHeight = th;
                    }
                }
                const avcC = subBoxes.find(box => box.type === 'avcC');
                if (avcC && avcC.end - avcC.dataStart >= 7) {
                    description = bytes.slice(avcC.dataStart, avcC.end);
                    const hex = n => n.toString(16).padStart(2, '0');
                    codec = `avc1.${hex(description[1])}${hex(description[2])}${hex(description[3])}`;
                }
            }

            const samples = [];
            const trackSampleLimit = handler === 'vide' ? maxVideoSamples : (includeAudio ? maxSamples : 0);
            const parseSamples = includeAudio || handler === 'vide';
            if (parseSamples && stsz && stts && stsc && (stco || co64)) {
                requireMp4Range(bytes, stsz.dataStart, 12, stsz.end, 'stsz');
                const uniformSize = readMp4U32(view, stsz.dataStart + 4);
                const sampleCount = readMp4U32(view, stsz.dataStart + 8);
                if (sampleCount > trackSampleLimit || parsedSampleTotal + sampleCount > maxSamples) {
                    throw new Error('MP4 样本总数过多');
                }
                if (uniformSize === 0) {
                    requireMp4Range(bytes, stsz.dataStart + 12, sampleCount * 4, stsz.end, 'stsz');
                }
                if (sampleCount > 0) {
                    parsedSampleTotal += sampleCount;
                    const sizes = new Uint32Array(sampleCount);
                    if (uniformSize > 0) sizes.fill(uniformSize);
                    else {
                        for (let i = 0; i < sampleCount; i++) sizes[i] = readMp4U32(view, stsz.dataStart + 12 + i * 4);
                    }

                    const chunkOffsets = [];
                    let chunkCount = 0;
                    if (stco) {
                        chunkCount = readMp4EntryCount(bytes, view, stco, 4, 'stco');
                        if (!chunkCount || chunkCount > sampleCount) throw new Error('MP4 stco/co64 与样本数不匹配');
                        for (let i = 0; i < chunkCount; i++) chunkOffsets.push(readMp4U32(view, stco.dataStart + 8 + i * 4));
                    } else {
                        chunkCount = readMp4EntryCount(bytes, view, co64, 8, 'co64');
                        if (!chunkCount || chunkCount > sampleCount) throw new Error('MP4 stco/co64 与样本数不匹配');
                        for (let i = 0; i < chunkCount; i++) {
                            chunkOffsets.push(readMp4U32(view, co64.dataStart + 8 + i * 8) * 4294967296
                                + readMp4U32(view, co64.dataStart + 12 + i * 8));
                        }
                    }

                    const stscCount = readMp4EntryCount(bytes, view, stsc, 12, 'stsc');
                    if (!stscCount || stscCount > chunkCount) throw new Error('MP4 stsc 条目无效');
                    const stscEntries = [];
                    for (let i = 0; i < stscCount; i++) {
                        const off = stsc.dataStart + 8 + i * 12;
                        const firstChunk = readMp4U32(view, off);
                        const samplesPerChunk = readMp4U32(view, off + 4);
                        if (firstChunk < 1 || firstChunk > chunkCount || samplesPerChunk < 1
                            || (i === 0 && firstChunk !== 1)
                            || (i > 0 && firstChunk <= stscEntries[i - 1].firstChunk)) {
                            throw new Error('MP4 stsc 条目无效');
                        }
                        stscEntries.push({ firstChunk, samplesPerChunk });
                    }
                    const offsets = new Float64Array(sampleCount);
                    let sampleIdx = 0;
                    let stscIndex = 0;
                    for (let ci = 0; ci < chunkOffsets.length && sampleIdx < sampleCount; ci++) {
                        const chunkNum = ci + 1;
                        while (stscIndex + 1 < stscEntries.length
                            && stscEntries[stscIndex + 1].firstChunk <= chunkNum) stscIndex++;
                        const spc = stscEntries[stscIndex].samplesPerChunk;
                        let pos = chunkOffsets[ci];
                        for (let k = 0; k < spc && sampleIdx < sampleCount; k++) {
                            offsets[sampleIdx] = pos;
                            pos += sizes[sampleIdx];
                            sampleIdx++;
                        }
                    }
                    if (sampleIdx !== sampleCount) throw new Error('MP4 stsc 与样本数不匹配');

                    const dtsArr = new Float64Array(sampleCount);
                    const durArr = new Uint32Array(sampleCount);
                    const sttsCount = readMp4EntryCount(bytes, view, stts, 8, 'stts');
                    let si = 0;
                    let curDts = 0;
                    for (let i = 0; i < sttsCount && si < sampleCount; i++) {
                        const cnt = readMp4U32(view, stts.dataStart + 8 + i * 8);
                        const delta = readMp4U32(view, stts.dataStart + 12 + i * 8);
                        for (let k = 0; k < cnt && si < sampleCount; k++) {
                            dtsArr[si] = curDts;
                            durArr[si] = delta;
                            curDts += delta;
                            si++;
                        }
                    }
                    if (si !== sampleCount) throw new Error('MP4 stts 与样本数不匹配');

                    const ctsArr = new Int32Array(sampleCount);
                    if (ctts) {
                        requireMp4Range(bytes, ctts.dataStart, 8, ctts.end, 'ctts');
                        const cVer = bytes[ctts.dataStart];
                        const cCount = readMp4U32(view, ctts.dataStart + 4);
                        if (cCount > MAX_MP4_SAMPLES) throw new Error('MP4 ctts 条目过多');
                        requireMp4Range(bytes, ctts.dataStart + 8, cCount * 8, ctts.end, 'ctts');
                        let csi = 0;
                        for (let i = 0; i < cCount && csi < sampleCount; i++) {
                            const cnt = readMp4U32(view, ctts.dataStart + 8 + i * 8);
                            const off = cVer === 1
                                ? view.getInt32(ctts.dataStart + 12 + i * 8, false)
                                : readMp4U32(view, ctts.dataStart + 12 + i * 8);
                            for (let k = 0; k < cnt && csi < sampleCount; k++) ctsArr[csi++] = off;
                        }
                        if (csi !== sampleCount) throw new Error('MP4 ctts 与样本数不匹配');
                    }

                    const keySet = new Set();
                    if (stss) {
                        const kCount = readMp4EntryCount(bytes, view, stss, 4, 'stss');
                        if (kCount > sampleCount) throw new Error('MP4 stss 条目过多');
                        for (let i = 0; i < kCount; i++) keySet.add(readMp4U32(view, stss.dataStart + 8 + i * 4) - 1);
                    }

                    for (let i = 0; i < sampleCount; i++) {
                        if (offsets[i] + sizes[i] > bytes.length) continue;
                        samples.push({
                            offset: offsets[i],
                            size: sizes[i],
                            dts: dtsArr[i],
                            pts: dtsArr[i] + ctsArr[i],
                            duration: durArr[i],
                            isKey: stss ? keySet.has(i) : true
                        });
                    }
                }
            }

            const track = {
                trackId, handler, timescale: timescale || 1000, duration,
                width, height, tkhdWidth, tkhdHeight, sarWidth, sarHeight, matrix, hasEditList, codec, description,
                sampleEntryRaw, sampleEntryType: sampleEntry.type,
                samples, rawBytes: bytes
            };
            tracks.push(track);
            tracksById.set(trackId, track);
        }

        // Parse fragmented MP4 moof/traf/trun boxes if tracks have no stbl samples
        const trackDtsCursor = new Map();
        for (const moof of topBoxes.filter(box => box.type === 'moof')) {
            let previousTrafDataEnd = moof.start;
            for (const traf of listBoxes(moof.dataStart, moof.end).filter(b => b.type === 'traf')) {
                const trafChildren = listBoxes(traf.dataStart, traf.end);
                const tfhd = trafChildren.find(b => b.type === 'tfhd');
                if (!tfhd || tfhd.dataStart + 8 > tfhd.end) continue;
                const tfFlags = (bytes[tfhd.dataStart + 1] << 16) | (bytes[tfhd.dataStart + 2] << 8) | bytes[tfhd.dataStart + 3];
                const trackId = readMp4U32(view, tfhd.dataStart + 4);
                const track = tracksById.get(trackId);
                if (!track || (!includeAudio && track.handler !== 'vide')) continue;
                const trackSampleLimit = track.handler === 'vide' ? maxVideoSamples : maxSamples;

                const def = trexDefaults.get(trackId) || { duration: 0, size: 0, flags: 0 };
                let p = tfhd.dataStart + 8;
                let baseDataOffset = tfFlags & 0x020000 ? moof.start : previousTrafDataEnd;
                if (tfFlags & 0x000001) {
                    baseDataOffset = readMp4U32(view, p) * 4294967296 + readMp4U32(view, p + 4);
                    p += 8;
                }
                if (tfFlags & 0x000002) p += 4; // sample_description_index
                const defaultDuration = (tfFlags & 0x000008) ? (p += 4, readMp4U32(view, p - 4)) : def.duration;
                const defaultSize = (tfFlags & 0x000010) ? (p += 4, readMp4U32(view, p - 4)) : def.size;
                const defaultFlags = (tfFlags & 0x000020) ? (p += 4, readMp4U32(view, p - 4)) : def.flags;

                const tfdt = trafChildren.find(b => b.type === 'tfdt');
                let curDts = trackDtsCursor.get(trackId) || 0;
                if (tfdt && tfdt.dataStart + 8 <= tfdt.end) {
                    const tfdtVer = bytes[tfdt.dataStart];
                    curDts = tfdtVer === 1
                        ? (readMp4U32(view, tfdt.dataStart + 4) * 4294967296 + readMp4U32(view, tfdt.dataStart + 8))
                        : readMp4U32(view, tfdt.dataStart + 4);
                }

                let dataPos = baseDataOffset;
                for (const trun of trafChildren.filter(b => b.type === 'trun')) {
                    requireMp4Range(bytes, trun.dataStart, 8, trun.end, 'trun');
                    const trVer = bytes[trun.dataStart];
                    const trFlags = (bytes[trun.dataStart + 1] << 16) | (bytes[trun.dataStart + 2] << 8) | bytes[trun.dataStart + 3];
                    const count = readMp4U32(view, trun.dataStart + 4);
                    if (count > trackSampleLimit || parsedSampleTotal + count > maxSamples) {
                        throw new Error('MP4 样本总数过多');
                    }
                    let tp = trun.dataStart + 8;
                    if (trFlags & 0x000001) {
                        requireMp4Range(bytes, tp, 4, trun.end, 'trun');
                        dataPos = baseDataOffset + view.getInt32(tp, false);
                        tp += 4;
                    }
                    let firstSampleFlags = defaultFlags;
                    const hasFirstFlags = Boolean(trFlags & 0x000004);
                    if (hasFirstFlags) {
                        requireMp4Range(bytes, tp, 4, trun.end, 'trun');
                        firstSampleFlags = readMp4U32(view, tp);
                        tp += 4;
                    }
                    const entrySize = (trFlags & 0x000100 ? 4 : 0)
                        + (trFlags & 0x000200 ? 4 : 0)
                        + (trFlags & 0x000400 ? 4 : 0)
                        + (trFlags & 0x000800 ? 4 : 0);
                    requireMp4Range(bytes, tp, count * entrySize, trun.end, 'trun');
                    parsedSampleTotal += count;
                    for (let i = 0; i < count; i++) {
                        const dur = (trFlags & 0x000100) ? (tp += 4, readMp4U32(view, tp - 4)) : defaultDuration;
                        const size = (trFlags & 0x000200) ? (tp += 4, readMp4U32(view, tp - 4)) : defaultSize;
                        const sFlags = (trFlags & 0x000400)
                            ? (tp += 4, readMp4U32(view, tp - 4))
                            : (i === 0 && hasFirstFlags ? firstSampleFlags : defaultFlags);
                        let cts = 0;
                        if (trFlags & 0x000800) {
                            cts = trVer === 0 ? readMp4U32(view, tp) : view.getInt32(tp, false);
                            tp += 4;
                        }
                        const isNonSync = Boolean((sFlags >>> 16) & 1);
                        if (dataPos >= 0 && dataPos + size <= bytes.length) {
                            track.samples.push({
                                offset: dataPos,
                                size,
                                dts: curDts,
                                pts: curDts + cts,
                                duration: dur,
                                isKey: !isNonSync
                            });
                        }
                        dataPos += size;
                        curDts += dur;
                    }
                }
                previousTrafDataEnd = dataPos;
                trackDtsCursor.set(trackId, curDts);
                if (curDts > track.duration) track.duration = curDts;
            }
        }

        return { movieTimescale, tracks };
    }

    function createPresentationSamples(track) {
        const ordered = [...track.samples].sort((a, b) => a.pts - b.pts || a.dts - b.dts);
        let cumulative = 0;
        return ordered.map((sample, index) => {
            const next = ordered[index + 1];
            const duration = next
                ? Math.max(1, next.pts - sample.pts)
                : Math.max(1, track.duration > 0 ? track.duration - cumulative : (sample.duration || 1));
            cumulative += duration;
            return { ...sample, presentationDuration: duration };
        });
    }

    function isIdentityTrackMatrix(matrix) {
        if (!matrix) return true;
        const identity = [0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000];
        return matrix.length === identity.length && matrix.every((value, index) => value === identity[index]);
    }

    function assertSupportedVideoMetadata(vTrack, aTrack = null, { allowTransform = false } = {}) {
        if (!allowTransform && (vTrack.sarWidth !== 1 || vTrack.sarHeight !== 1 || !isIdentityTrackMatrix(vTrack.matrix))) {
            throw new Error('当前 MP4 使用非 1:1 像素宽高比或旋转/变换矩阵');
        }
        if (aTrack?.hasEditList) {
            throw new Error('当前 MP4 音轨含编辑列表或 priming，请改用本地 FFmpeg 命令以保留时间轴');
        }
    }

    function createCropDetector(width, height, limit = 24, round = 2) {
        let x1 = width - 1;
        let y1 = height - 1;
        let x2 = 0;
        let y2 = 0;
        let frameCount = 0;

        function updateFromLuma(yData, stride, offset = 0) {
            frameCount += 1;
            const rowDark = row => {
                let sum = 0;
                const base = offset + row * stride;
                for (let x = 0; x < width; x++) sum += yData[base + x];
                return sum <= limit * width;
            };
            const colDark = col => {
                let sum = 0;
                let ptr = offset + col;
                for (let y = 0; y < height; y++) {
                    sum += yData[ptr];
                    ptr += stride;
                }
                return sum <= limit * height;
            };
            let top = 0;
            while (top < y1 && rowDark(top)) top++;
            if (top < y1) y1 = top;

            let bottom = height - 1;
            while (bottom > y2 && rowDark(bottom)) bottom--;
            if (bottom > y2) y2 = bottom;

            let left = 0;
            while (left < x1 && colDark(left)) left++;
            if (left < x1) x1 = left;

            let right = width - 1;
            while (right > x2 && colDark(right)) right--;
            if (right > x2) x2 = right;
        }

        function updateFromRgba(rgba) {
            const yPlane = new Uint8Array(width * height);
            for (let i = 0, p = 0; i < yPlane.length; i++, p += 4) {
                yPlane[i] = 16 + ((66 * rgba[p] + 129 * rgba[p + 1] + 25 * rgba[p + 2] + 128) >> 8);
            }
            updateFromLuma(yPlane, width, 0);
        }

        function finish() {
            if (!frameCount || x2 < x1 || y2 < y1) {
                return { x: 0, y: 0, w: width, h: height, cropped: false };
            }
            let x = x1;
            let y = y1;
            let w = x2 - x1 + 1;
            let h = y2 - y1 + 1;
            if (round > 1) {
                if (x % round !== 0) {
                    const delta = round - (x % round);
                    x += delta;
                    w -= delta;
                }
                if (y % round !== 0) {
                    const delta = round - (y % round);
                    y += delta;
                    h -= delta;
                }
                w = Math.floor(w / round) * round;
                h = Math.floor(h / round) * round;
            }
            if (w < 16 || h < 16 || x + w > width || y + h > height || w * h < width * height * 0.25) {
                return { x: 0, y: 0, w: width, h: height, cropped: false };
            }
            const cropped = x !== 0 || y !== 0 || w !== width || h !== height;
            return { x, y, w, h, cropped };
        }

        return { updateFromLuma, updateFromRgba, finish };
    }

    function readFrameVisibleBox(frame, fallbackWidth, fallbackHeight) {
        const codedW = Number(frame?.codedWidth) > 0 ? Math.floor(frame.codedWidth) : 0;
        const codedH = Number(frame?.codedHeight) > 0 ? Math.floor(frame.codedHeight) : 0;
        const visRect = frame?.visibleRect;
        const rawX = Number(visRect?.x);
        const rawY = Number(visRect?.y);
        const rawW = Number(visRect?.width);
        const rawH = Number(visRect?.height);
        const visX = Number.isFinite(rawX) && rawX > 0 ? Math.floor(rawX) : 0;
        const visY = Number.isFinite(rawY) && rawY > 0 ? Math.floor(rawY) : 0;
        let visW = Number.isFinite(rawW) && rawW > 0
            ? Math.floor(rawW) : (codedW || Number(frame?.displayWidth) || fallbackWidth || 0);
        let visH = Number.isFinite(rawH) && rawH > 0
            ? Math.floor(rawH) : (codedH || Number(frame?.displayHeight) || fallbackHeight || 0);
        if (codedW > 0 && visX + visW > codedW) visW = Math.max(0, codedW - visX);
        if (codedH > 0 && visY + visH > codedH) visH = Math.max(0, codedH - visY);
        return { visX, visY, visW, visH, codedW, codedH };
    }

    async function scanVideoFrameLuma(frame, origW, origH, detector, canvasState, signal) {
        const { visX, visY, visW, visH } = readFrameVisibleBox(frame, origW, origH);
        const canUseLumaCopy = (frame.format === 'I420' || frame.format === 'NV12' || frame.format === 'I420A')
            && typeof frame.allocationSize === 'function'
            && typeof frame.copyTo === 'function'
            && visW >= origW && visH >= origH
            && !canvasState.copyFailed;
        if (canUseLumaCopy) {
            try {
                const size = frame.allocationSize();
                if (!Number.isFinite(size) || size <= 0) throw new Error('VideoFrame allocationSize 无效');
                const buf = new Uint8Array(size);
                const layout = await awaitWithTimeout(
                    frame.copyTo(buf),
                    signal,
                    WEBCODECS_COPY_TIMEOUT_MS,
                    'VideoFrame.copyTo 超时'
                );
                const yPlane = Array.isArray(layout) ? layout[0] : null;
                const stride = Number(yPlane?.stride);
                const baseOffset = Number(yPlane?.offset);
                const startOffset = baseOffset + visY * stride + visX;
                if (!Number.isFinite(stride) || stride < origW
                    || !Number.isFinite(baseOffset) || baseOffset < 0
                    || startOffset < 0
                    || startOffset + (origH - 1) * stride + origW > buf.length) {
                    throw new Error('VideoFrame Y 平面布局越界');
                }
                detector.updateFromLuma(buf, stride, startOffset);
                return;
            } catch (error) {
                if (isAbortError(error)) throw error;
                canvasState.copyFailed = true;
                console.debug('[视频嗅探] VideoFrame.copyTo 不可用，改用 Canvas 读取像素', error);
            }
        }
        if (!canvasState.canvas) {
            canvasState.canvas = document.createElement('canvas');
            canvasState.canvas.width = origW;
            canvasState.canvas.height = origH;
            canvasState.ctx = canvasState.canvas.getContext('2d', { willReadFrequently: true });
            if (!canvasState.ctx) throw new Error('无法创建 2D Canvas 上下文');
        }
        canvasState.ctx.drawImage(frame, 0, 0, origW, origH);
        detector.updateFromRgba(canvasState.ctx.getImageData(0, 0, origW, origH).data);
    }

    async function decodeVideoFramesAttempt(videoTrack, config, signal, onFrame, {
        configTimeoutMs = WEBCODECS_CONFIG_TIMEOUT_MS,
        stallTimeoutMs = WEBCODECS_STALL_TIMEOUT_MS,
        passTimeoutMs = WEBCODECS_PASS_TIMEOUT_MS
    } = {}) {
        if (typeof VideoDecoder !== 'function' || typeof EncodedVideoChunk !== 'function'
            || typeof VideoDecoder.isConfigSupported !== 'function') {
            throw new Error('当前浏览器不支持完整 WebCodecs VideoDecoder');
        }
        const supported = await awaitWithTimeout(
            VideoDecoder.isConfigSupported(config),
            signal,
            configTimeoutMs,
            'WebCodecs 解码能力检测超时'
        );
        if (!supported?.supported) throw new Error(`浏览器暂不支持解码 ${videoTrack.codec}`);

        const queue = [];
        let decodeError = null;
        let consumerError = null;
        let timeoutError = null;
        let frameIndex = 0;
        let finished = false;
        let drainPromise = null;
        let stallTimer = 0;
        let passTimer = 0;
        const waiters = new Set();
        const passController = new AbortController();

        const getFatalError = () => {
            if (signal?.aborted) return createAbortError();
            return decodeError || consumerError || timeoutError || null;
        };

        const wakeWaiters = () => {
            if (!waiters.size) return;
            const snapshot = [...waiters];
            waiters.clear();
            for (const wake of snapshot) wake();
        };

        const closeQueuedFrames = () => {
            while (queue.length > 0) {
                const leftover = queue.shift();
                try { leftover?.close?.(); } catch (_) {}
            }
        };

        const resetStallTimer = () => {
            if (stallTimer) window.clearTimeout(stallTimer);
            stallTimer = 0;
            if (finished || !(stallTimeoutMs > 0)) return;
            stallTimer = window.setTimeout(() => {
                if (finished) return;
                timeoutError ||= createTimeoutError('WebCodecs 解码无响应超时');
                passController.abort();
                closeQueuedFrames();
                wakeWaiters();
            }, stallTimeoutMs);
        };

        const pumpQueue = async () => {
            try {
                while (queue.length > 0) {
                    const frame = queue.shift();
                    try {
                        const fatal = getFatalError();
                        if (fatal) {
                            consumerError ||= fatal;
                            break;
                        }
                        resetStallTimer();
                        await onFrame(frame, frameIndex++, passController.signal);
                        resetStallTimer();
                    } catch (error) {
                        const wrapped = error instanceof Error ? error : new Error(String(error || '视频帧处理失败'));
                        if (!isAbortError(wrapped)) wrapped.fromConsumer = true;
                        consumerError ||= wrapped;
                        passController.abort();
                        break;
                    } finally {
                        try { frame?.close?.(); } catch (_) {}
                        wakeWaiters();
                    }
                }
            } finally {
                if (getFatalError()) closeQueuedFrames();
                drainPromise = null;
                wakeWaiters();
                if (!finished && !getFatalError() && queue.length > 0) {
                    drainPromise = pumpQueue();
                }
            }
        };

        const kickDrain = () => {
            if (!drainPromise && queue.length > 0) {
                drainPromise = pumpQueue();
            }
        };

        const decoder = new VideoDecoder({
            output: frame => {
                if (finished || getFatalError()) {
                    try { frame?.close?.(); } catch (_) {}
                    return;
                }
                resetStallTimer();
                queue.push(frame);
                kickDrain();
                wakeWaiters();
            },
            error: err => {
                decodeError ||= (err instanceof Error ? err : new Error(String(err || 'WebCodecs 解码错误')));
                passController.abort();
                closeQueuedFrames();
                wakeWaiters();
            }
        });

        const onDequeue = () => {
            if (!finished) resetStallTimer();
            wakeWaiters();
        };
        const onAbort = () => {
            passController.abort();
            closeQueuedFrames();
            wakeWaiters();
        };

        if (typeof decoder.addEventListener === 'function') {
            try { decoder.addEventListener('dequeue', onDequeue); } catch (_) {}
        }
        signal?.addEventListener('abort', onAbort, { once: true });

        const waitForChange = (pollMs = 0) => new Promise(resolve => {
            let done = false;
            let pollTimer = 0;
            const finish = () => {
                if (done) return;
                done = true;
                if (pollTimer) window.clearTimeout(pollTimer);
                waiters.delete(finish);
                resolve();
            };
            waiters.add(finish);
            if (pollMs > 0) pollTimer = window.setTimeout(finish, pollMs);
        });

        try {
            if (typeof decoder.configure !== 'function' || typeof decoder.decode !== 'function'
                || typeof decoder.flush !== 'function') {
                throw new Error('当前浏览器 VideoDecoder 接口不完整');
            }
            if (passTimeoutMs > 0) {
                passTimer = window.setTimeout(() => {
                    if (finished) return;
                    timeoutError ||= createTimeoutError('WebCodecs 解码总耗时超时');
                    passController.abort();
                    closeQueuedFrames();
                    wakeWaiters();
                }, passTimeoutMs);
            }
            resetStallTimer();
            decoder.configure(config);

            const timescale = videoTrack.timescale || 1000;
            for (let i = 0; i < videoTrack.samples.length; i++) {
                const fatal = getFatalError();
                if (fatal) throw fatal;
                if (decoder.state === 'closed') {
                    throw decodeError || new Error('WebCodecs VideoDecoder 已关闭');
                }
                const sample = videoTrack.samples[i];
                const chunkData = videoTrack.rawBytes.subarray(sample.offset, sample.offset + sample.size);
                decoder.decode(new EncodedVideoChunk({
                    type: sample.isKey ? 'key' : 'delta',
                    timestamp: Math.round((sample.pts * 1e6) / timescale),
                    duration: Math.round((sample.duration * 1e6) / timescale),
                    data: chunkData
                }));

                while (!getFatalError() && (queue.length >= 2 || (Number(decoder.decodeQueueSize) || 0) >= 6)) {
                    kickDrain();
                    await waitForChange(25);
                }
            }

            const preFlushFatal = getFatalError();
            if (preFlushFatal) throw preFlushFatal;

            let flushDone = false;
            let flushError = null;
            const flushPromise = Promise.resolve().then(() => decoder.flush()).then(
                () => {
                    flushDone = true;
                    wakeWaiters();
                },
                error => {
                    flushError = error;
                    flushDone = true;
                    wakeWaiters();
                }
            );

            while (!flushDone) {
                const fatal = getFatalError();
                if (fatal) {
                    flushPromise.catch(() => {});
                    throw fatal;
                }
                kickDrain();
                await waitForChange(50);
            }

            if (flushError) {
                const fatal = getFatalError();
                throw fatal || flushError;
            }

            while (drainPromise || queue.length > 0) {
                const fatal = getFatalError();
                if (fatal) throw fatal;
                kickDrain();
                await waitForChange(50);
            }

            const finalFatal = getFatalError();
            if (finalFatal) throw finalFatal;
            if (frameIndex === 0) throw new Error('WebCodecs 未解码出任何视频帧');
            return frameIndex;
        } catch (error) {
            if (error && typeof error === 'object') error.decodedFrameCount = frameIndex;
            throw error;
        } finally {
            finished = true;
            passController.abort();
            if (stallTimer) window.clearTimeout(stallTimer);
            if (passTimer) window.clearTimeout(passTimer);
            signal?.removeEventListener('abort', onAbort);
            if (typeof decoder.removeEventListener === 'function') {
                try { decoder.removeEventListener('dequeue', onDequeue); } catch (_) {}
            }
            closeQueuedFrames();
            try {
                if (decoder.state !== 'closed') decoder.close();
            } catch (_) {}
            wakeWaiters();
        }
    }

    async function decodeVideoFramesPass(videoTrack, signal, onFrame, options = {}) {
        const {
            allowSoftwareRetry = true,
            retrySoftwareOnTimeout = false,
            configTimeoutMs = WEBCODECS_CONFIG_TIMEOUT_MS,
            stallTimeoutMs = WEBCODECS_STALL_TIMEOUT_MS,
            passTimeoutMs = WEBCODECS_PASS_TIMEOUT_MS
        } = options;
        const baseConfig = {
            codec: videoTrack.codec,
            codedWidth: videoTrack.width,
            codedHeight: videoTrack.height,
            description: videoTrack.description
        };
        try {
            return await decodeVideoFramesAttempt(videoTrack, baseConfig, signal, onFrame, {
                configTimeoutMs, stallTimeoutMs, passTimeoutMs
            });
        } catch (firstError) {
            if (!allowSoftwareRetry || isAbortError(firstError) || firstError?.name === 'MediaLimitError'
                || firstError?.fromConsumer || (firstError?.decodedFrameCount || 0) > 0
                || (isTimeoutError(firstError) && !retrySoftwareOnTimeout)) {
                throw firstError;
            }
            if (typeof VideoDecoder !== 'function' || typeof EncodedVideoChunk !== 'function'
                || typeof VideoDecoder.isConfigSupported !== 'function') {
                throw firstError;
            }
            console.debug('[视频嗅探] WebCodecs 默认解码失败，尝试 software 解码兜底', firstError);
            return await decodeVideoFramesAttempt(
                videoTrack,
                { ...baseConfig, hardwareAcceleration: 'prefer-software' },
                signal,
                onFrame,
                { configTimeoutMs, stallTimeoutMs, passTimeoutMs }
            );
        }
    }

    async function createCroppedVideoFrame(frame, crop, fallbackDurationUs, cropCanvas, cropCtx, signal) {
        const timestamp = frame.timestamp;
        const duration = frame.duration || fallbackDurationUs;
        const { visX, visY, visW, visH } = readFrameVisibleBox(frame, crop.w, crop.h);
        if ((frame.format === 'I420' || frame.format === 'NV12')
            && typeof frame.allocationSize === 'function'
            && typeof frame.copyTo === 'function') {
            try {
                const size = frame.allocationSize();
                if (!Number.isFinite(size) || size <= 0) throw new Error('VideoFrame allocationSize 无效');
                const src = new Uint8Array(size);
                const layout = await awaitWithTimeout(
                    frame.copyTo(src),
                    signal,
                    WEBCODECS_COPY_TIMEOUT_MS,
                    'VideoFrame.copyTo 超时'
                );
                const w = crop.w;
                const h = crop.h;
                const srcX = visX + crop.x;
                const srcY = visY + crop.y;
                const cw = w >> 1;
                const ch = h >> 1;
                const cx = srcX >> 1;
                const cy = srcY >> 1;
                const colorSpace = frame.colorSpace?.toJSON ? frame.colorSpace.toJSON() : undefined;
                if (frame.format === 'I420') {
                    if (!Array.isArray(layout) || layout.length < 3
                        || layout[0].offset + (srcY + h - 1) * layout[0].stride + srcX + w > src.length
                        || layout[1].offset + (cy + ch - 1) * layout[1].stride + cx + cw > src.length
                        || layout[2].offset + (cy + ch - 1) * layout[2].stride + cx + cw > src.length) {
                        throw new Error('I420 平面布局越界');
                    }
                    const out = new Uint8Array(w * h + cw * ch * 2);
                    let dst = 0;
                    for (let y = 0; y < h; y++) {
                        const sOff = layout[0].offset + (srcY + y) * layout[0].stride + srcX;
                        out.set(src.subarray(sOff, sOff + w), dst);
                        dst += w;
                    }
                    for (let y = 0; y < ch; y++) {
                        const sOff = layout[1].offset + (cy + y) * layout[1].stride + cx;
                        out.set(src.subarray(sOff, sOff + cw), dst);
                        dst += cw;
                    }
                    for (let y = 0; y < ch; y++) {
                        const sOff = layout[2].offset + (cy + y) * layout[2].stride + cx;
                        out.set(src.subarray(sOff, sOff + cw), dst);
                        dst += cw;
                    }
                    return new VideoFrame(out, {
                        format: 'I420', codedWidth: w, codedHeight: h,
                        timestamp, duration, colorSpace
                    });
                }
                if (!Array.isArray(layout) || layout.length < 2
                    || layout[0].offset + (srcY + h - 1) * layout[0].stride + srcX + w > src.length
                    || layout[1].offset + (cy + ch - 1) * layout[1].stride + (cx << 1) + w > src.length) {
                    throw new Error('NV12 平面布局越界');
                }
                const out = new Uint8Array(w * h + w * ch);
                let dst = 0;
                for (let y = 0; y < h; y++) {
                    const sOff = layout[0].offset + (srcY + y) * layout[0].stride + srcX;
                    out.set(src.subarray(sOff, sOff + w), dst);
                    dst += w;
                }
                for (let y = 0; y < ch; y++) {
                    const sOff = layout[1].offset + (cy + y) * layout[1].stride + (cx << 1);
                    out.set(src.subarray(sOff, sOff + w), dst);
                    dst += w;
                }
                return new VideoFrame(out, {
                    format: 'NV12', codedWidth: w, codedHeight: h,
                    timestamp, duration, colorSpace
                });
            } catch (error) {
                if (isAbortError(error)) throw error;
                console.debug('[视频嗅探] 裁切帧 YUV copyTo 失败，改用 Canvas 兜底', error);
            }
        }
        const dispW = frame.displayWidth || visW;
        const dispH = frame.displayHeight || visH;
        const scaleX = visW > 0 ? dispW / visW : 1;
        const scaleY = visH > 0 ? dispH / visH : 1;
        cropCtx.drawImage(
            frame,
            crop.x * scaleX, crop.y * scaleY, crop.w * scaleX, crop.h * scaleY,
            0, 0, crop.w, crop.h
        );
        return new VideoFrame(cropCanvas, { timestamp, duration });
    }

    function mp4U32(value) {
        const buf = new Uint8Array(4);
        new DataView(buf.buffer).setUint32(0, value >>> 0, false);
        return buf;
    }

    function mp4U16(value) {
        const buf = new Uint8Array(2);
        new DataView(buf.buffer).setUint16(0, value & 0xffff, false);
        return buf;
    }

    function asciiBytes(text) {
        const buf = new Uint8Array(text.length);
        for (let i = 0; i < text.length; i++) buf[i] = text.charCodeAt(i) & 0xff;
        return buf;
    }

    function concatUint8Arrays(parts) {
        let total = 0;
        for (const part of parts) total += part.length;
        const out = new Uint8Array(total);
        let offset = 0;
        for (const part of parts) {
            out.set(part, offset);
            offset += part.length;
        }
        return out;
    }

    function makeMp4Box(type, ...parts) {
        const body = concatUint8Arrays(parts);
        return concatUint8Arrays([mp4U32(8 + body.length), asciiBytes(type), body]);
    }

    function makeMp4FullBox(type, version, flags, ...parts) {
        const vf = new Uint8Array([version & 0xff, (flags >> 16) & 0xff, (flags >> 8) & 0xff, flags & 0xff]);
        return makeMp4Box(type, vf, ...parts);
    }

    function buildMp4Mux({
        width, height, timescale, videoChunks, avcC, audioTrack = null,
        sarWidth = 1, sarHeight = 1, trackMatrix = null
    }) {
        if (!videoChunks?.length) throw new Error('无有效视频帧可封装');
        if (!avcC || avcC.length < 7) throw new Error('缺少 H.264 avcC 配置');

        const ftyp = makeMp4Box('ftyp', asciiBytes('isom'), mp4U32(512), asciiBytes('isomiso2avc1mp41'));
        const videoDurs = videoChunks.map(c => Math.max(1, c.durationTicks));
        const totalVideoTicks = videoDurs.reduce((a, b) => a + b, 0);
        const hasAudio = Boolean(audioTrack?.samples?.length && audioTrack.sampleEntryRaw);
        const audioDurs = hasAudio ? audioTrack.samples.map(s => Math.max(1, s.duration)) : [];
        const totalAudioTicks = audioDurs.reduce((a, b) => a + b, 0);
        const mvhdTimescale = 1000;
        const videoMovieDuration = Math.max(1, Math.round((totalVideoTicks / timescale) * mvhdTimescale));
        const audioMovieDuration = hasAudio
            ? Math.max(1, Math.round((totalAudioTicks / (audioTrack.timescale || 48000)) * mvhdTimescale))
            : 0;
        const movieDuration = Math.max(videoMovieDuration, audioMovieDuration);

        function buildStts(durs) {
            const runs = [];
            for (const d of durs) {
                if (runs.length && runs[runs.length - 1][1] === d) runs[runs.length - 1][0]++;
                else runs.push([1, d]);
            }
            const parts = [mp4U32(runs.length)];
            for (const [cnt, delta] of runs) parts.push(mp4U32(cnt), mp4U32(delta));
            return makeMp4FullBox('stts', 0, 0, ...parts);
        }

        function buildStsz(sizes) {
            const parts = [mp4U32(0), mp4U32(sizes.length)];
            for (const size of sizes) parts.push(mp4U32(size));
            return makeMp4FullBox('stsz', 0, 0, ...parts);
        }

        function buildStss(chunks) {
            const keys = [];
            for (let i = 0; i < chunks.length; i++) if (chunks[i].isKey) keys.push(i + 1);
            const parts = [mp4U32(keys.length)];
            for (const k of keys) parts.push(mp4U32(k));
            return makeMp4FullBox('stss', 0, 0, ...parts);
        }

        function buildStsc(count) {
            return makeMp4FullBox('stsc', 0, 0, mp4U32(1), mp4U32(1), mp4U32(count), mp4U32(1));
        }

        function buildStco(offset) {
            return makeMp4FullBox('stco', 0, 0, mp4U32(1), mp4U32(offset));
        }

        const identityMatrix = concatUint8Arrays([
            mp4U32(0x00010000), mp4U32(0), mp4U32(0),
            mp4U32(0), mp4U32(0x00010000), mp4U32(0),
            mp4U32(0), mp4U32(0), mp4U32(0x40000000)
        ]);
        const videoMatrix = Array.isArray(trackMatrix) && trackMatrix.length === 9
            ? concatUint8Arrays(trackMatrix.map(value => mp4U32(value)))
            : identityMatrix;
        const safeSarWidth = Number.isInteger(sarWidth) && sarWidth > 0 ? sarWidth : 1;
        const safeSarHeight = Number.isInteger(sarHeight) && sarHeight > 0 ? sarHeight : 1;
        const dinf = makeMp4Box('dinf', makeMp4FullBox('dref', 0, 0, mp4U32(1), makeMp4FullBox('url ', 0, 1)));

        const avc1Head = new Uint8Array(78);
        const avc1View = new DataView(avc1Head.buffer);
        avc1View.setUint16(6, 1, false);
        avc1View.setUint16(24, width, false);
        avc1View.setUint16(26, height, false);
        avc1View.setUint32(28, 0x00480000, false);
        avc1View.setUint32(32, 0x00480000, false);
        avc1View.setUint16(40, 1, false);
        avc1View.setUint16(74, 0x0018, false);
        avc1View.setInt16(76, -1, false);
        const avc1 = makeMp4Box('avc1', avc1Head, makeMp4Box('avcC', avcC), makeMp4Box('pasp', mp4U32(safeSarWidth), mp4U32(safeSarHeight)));
        const videoStsd = makeMp4FullBox('stsd', 0, 0, mp4U32(1), avc1);

        const tkhdWidthFixed = safeSarWidth === safeSarHeight
            ? (width << 16)
            : Math.max(1, Math.round((width * safeSarWidth / safeSarHeight) * 65536));
        const tkhdHeightFixed = height << 16;

        function buildVideoTrak(mdatVideoOffset) {
            const tkhd = makeMp4FullBox('tkhd', 0, 3,
                mp4U32(0), mp4U32(0), mp4U32(1), mp4U32(0), mp4U32(videoMovieDuration),
                new Uint8Array(8), mp4U16(0), mp4U16(0), mp4U16(0), mp4U16(0),
                videoMatrix, mp4U32(tkhdWidthFixed), mp4U32(tkhdHeightFixed)
            );
            const mdhd = makeMp4FullBox('mdhd', 0, 0, mp4U32(0), mp4U32(0), mp4U32(timescale), mp4U32(totalVideoTicks), mp4U16(0x55c4), mp4U16(0));
            const hdlr = makeMp4FullBox('hdlr', 0, 0, mp4U32(0), asciiBytes('vide'), new Uint8Array(12), asciiBytes('VideoHandler\0'));
            const vmhd = makeMp4FullBox('vmhd', 0, 1, new Uint8Array(8));
            const stbl = makeMp4Box('stbl',
                videoStsd,
                buildStts(videoDurs),
                buildStss(videoChunks),
                buildStsc(videoChunks.length),
                buildStsz(videoChunks.map(c => c.data.length)),
                buildStco(mdatVideoOffset)
            );
            return makeMp4Box('trak', tkhd, makeMp4Box('mdia', mdhd, hdlr, makeMp4Box('minf', vmhd, dinf, stbl)));
        }

        function buildAudioTrak(mdatAudioOffset) {
            if (!hasAudio) return null;
            const tkhd = makeMp4FullBox('tkhd', 0, 3,
                mp4U32(0), mp4U32(0), mp4U32(2), mp4U32(0), mp4U32(audioMovieDuration),
                new Uint8Array(8), mp4U16(0), mp4U16(0), mp4U16(0x0100), mp4U16(0),
                identityMatrix, mp4U32(0), mp4U32(0)
            );
            const mdhd = makeMp4FullBox('mdhd', 0, 0, mp4U32(0), mp4U32(0), mp4U32(audioTrack.timescale || 48000), mp4U32(totalAudioTicks), mp4U16(0x55c4), mp4U16(0));
            const hdlr = makeMp4FullBox('hdlr', 0, 0, mp4U32(0), asciiBytes('soun'), new Uint8Array(12), asciiBytes('SoundHandler\0'));
            const smhd = makeMp4FullBox('smhd', 0, 0, new Uint8Array(4));
            const aStsd = makeMp4FullBox('stsd', 0, 0, mp4U32(1), audioTrack.sampleEntryRaw);
            const stbl = makeMp4Box('stbl',
                aStsd,
                buildStts(audioDurs),
                buildStsc(audioTrack.samples.length),
                buildStsz(audioTrack.samples.map(s => s.size)),
                buildStco(mdatAudioOffset)
            );
            return makeMp4Box('trak', tkhd, makeMp4Box('mdia', mdhd, hdlr, makeMp4Box('minf', smhd, dinf, stbl)));
        }

        const mvhd = makeMp4FullBox('mvhd', 0, 0,
            mp4U32(0), mp4U32(0), mp4U32(mvhdTimescale), mp4U32(movieDuration),
            mp4U32(0x00010000), mp4U16(0x0100), new Uint8Array(10),
            identityMatrix, new Uint8Array(24), mp4U32(hasAudio ? 3 : 2)
        );

        const videoDataSize = videoChunks.reduce((sum, chunk) => sum + chunk.data.length, 0);
        const audioDataSize = hasAudio
            ? audioTrack.samples.reduce((sum, sample) => sum + sample.size, 0)
            : 0;
        if (videoDataSize + audioDataSize > MAX_BROWSER_MP4_OUTPUT_BYTES) {
            throw createMediaLimitError('MP4 输出超过 64 MiB 浏览器内处理上限');
        }
        const videoDataBytes = concatUint8Arrays(videoChunks.map(c => c.data));
        const audioDataBytes = hasAudio
            ? concatUint8Arrays(audioTrack.samples.map(s => audioTrack.rawBytes.subarray(s.offset, s.offset + s.size)))
            : new Uint8Array(0);

        const dummyAudio = buildAudioTrak(0);
        const dummyMoov = makeMp4Box('moov', mvhd, buildVideoTrak(0), ...(dummyAudio ? [dummyAudio] : []));
        const videoOffset = ftyp.length + dummyMoov.length + 8;
        const audioOffset = videoOffset + videoDataBytes.length;

        const finalAudio = buildAudioTrak(audioOffset);
        const finalMoov = makeMp4Box('moov', mvhd, buildVideoTrak(videoOffset), ...(finalAudio ? [finalAudio] : []));
        const mdat = makeMp4Box('mdat', videoDataBytes, audioDataBytes);
        return concatUint8Arrays([ftyp, finalMoov, mdat]);
    }

    function createMediaLimitError(message) {
        const error = new Error(message);
        error.name = 'MediaLimitError';
        return error;
    }

    function ensureGifFrameBudget(width, height, frameCount) {
        if (!Number.isInteger(width) || !Number.isInteger(height)
            || ![width, height, frameCount].every(value => Number.isInteger(value) && value > 0)) {
            throw new Error('没有可编码的 GIF 视频帧');
        }
        if (width > 65535 || height > 65535) {
            throw createMediaLimitError('GIF 尺寸超过 65535 像素限制');
        }
        if (width * height * frameCount > MAX_BROWSER_GIF_PIXELS) {
            throw createMediaLimitError(`GIF 解码帧超过 ${Math.round(MAX_BROWSER_GIF_PIXELS / 1024 / 1024)} Mi 像素上限，请先用本地 FFmpeg 缩小尺寸或帧数`);
        }
    }

    function buildMedianCutPalette(rgbaFrames, maxColors = 256) {
        const counts = new Map();
        const totalPixels = rgbaFrames.length * (rgbaFrames[0].length >> 2);
        const step = Math.max(1, Math.floor(totalPixels / 65536));
        let idx = 0;
        for (const rgba of rgbaFrames) {
            for (let p = 0; p < rgba.length; p += 4) {
                if (idx % step === 0) {
                    const key = ((rgba[p] >> 2) << 12) | ((rgba[p + 1] >> 2) << 6) | (rgba[p + 2] >> 2);
                    counts.set(key, (counts.get(key) || 0) + 1);
                }
                idx++;
            }
        }
        const items = [];
        for (const [k, weight] of counts) {
            items.push({
                r: ((k >> 12) & 63) * 4 + 2,
                g: ((k >> 6) & 63) * 4 + 2,
                b: (k & 63) * 4 + 2,
                w: weight
            });
        }
        if (!items.length) return { palette: new Uint8Array(256 * 3), count: 1 };

        function boxStats(arr) {
            let rMin = 255, rMax = 0, gMin = 255, gMax = 0, bMin = 255, bMax = 0, totalW = 0;
            for (const it of arr) {
                if (it.r < rMin) rMin = it.r;
                if (it.r > rMax) rMax = it.r;
                if (it.g < gMin) gMin = it.g;
                if (it.g > gMax) gMax = it.g;
                if (it.b < bMin) bMin = it.b;
                if (it.b > bMax) bMax = it.b;
                totalW += it.w;
            }
            const rRange = rMax - rMin;
            const gRange = gMax - gMin;
            const bRange = bMax - bMin;
            const ch = gRange >= rRange && gRange >= bRange ? 'g' : (rRange >= bRange ? 'r' : 'b');
            return { arr, range: Math.max(rRange, gRange, bRange), ch, totalW };
        }

        const boxes = [boxStats(items)];
        while (boxes.length < maxColors) {
            let bestIdx = -1;
            let bestScore = -1;
            for (let i = 0; i < boxes.length; i++) {
                const box = boxes[i];
                if (box.arr.length < 2 || box.range === 0) continue;
                const score = box.range * Math.sqrt(box.totalW);
                if (score > bestScore) {
                    bestScore = score;
                    bestIdx = i;
                }
            }
            if (bestIdx < 0) break;
            const box = boxes.splice(bestIdx, 1)[0];
            box.arr.sort((a, b) => a[box.ch] - b[box.ch]);
            const half = box.totalW / 2;
            let acc = 0;
            let split = 1;
            for (let i = 0; i < box.arr.length - 1; i++) {
                acc += box.arr[i].w;
                if (acc >= half) {
                    split = i + 1;
                    break;
                }
            }
            boxes.push(boxStats(box.arr.slice(0, split)), boxStats(box.arr.slice(split)));
        }

        const palette = new Uint8Array(256 * 3);
        const count = Math.min(256, boxes.length);
        for (let i = 0; i < count; i++) {
            let rSum = 0, gSum = 0, bSum = 0, wSum = 0;
            for (const it of boxes[i].arr) {
                rSum += it.r * it.w;
                gSum += it.g * it.w;
                bSum += it.b * it.w;
                wSum += it.w;
            }
            if (wSum > 0) {
                palette[i * 3] = Math.round(rSum / wSum);
                palette[i * 3 + 1] = Math.round(gSum / wSum);
                palette[i * 3 + 2] = Math.round(bSum / wSum);
            }
        }
        return { palette, count };
    }

    function lzwEncodeGif(indices) {
        const minCodeSize = 8;
        const clearCode = 256;
        const eoiCode = 257;
        const chunks = [];
        let block = new Uint8Array(255);
        let blockLen = 0;
        let bitBuf = 0;
        let bitCnt = 0;

        function emitByte(value) {
            block[blockLen++] = value;
            if (blockLen === 255) {
                chunks.push(new Uint8Array([255]), block);
                block = new Uint8Array(255);
                blockLen = 0;
            }
        }

        function emitCode(code, size) {
            bitBuf |= code << bitCnt;
            bitCnt += size;
            while (bitCnt >= 8) {
                emitByte(bitBuf & 0xff);
                bitBuf >>>= 8;
                bitCnt -= 8;
            }
        }

        const tableSize = 8192;
        const keys = new Int32Array(tableSize).fill(-1);
        const vals = new Int16Array(tableSize);
        let codeSize = 9;
        let nextCode = 258;

        function resetTable() {
            keys.fill(-1);
            codeSize = 9;
            nextCode = 258;
        }

        emitCode(clearCode, codeSize);
        if (indices.length > 0) {
            let prefix = indices[0];
            for (let i = 1; i < indices.length; i++) {
                const k = indices[i];
                const key = (prefix << 8) | k;
                let slot = ((key * 2654435761) >>> 19) & (tableSize - 1);
                let found = -1;
                while (keys[slot] !== -1) {
                    if (keys[slot] === key) {
                        found = vals[slot];
                        break;
                    }
                    slot = (slot + 1) & (tableSize - 1);
                }
                if (found !== -1) {
                    prefix = found;
                } else {
                    emitCode(prefix, codeSize);
                    if (nextCode < 4096) {
                        keys[slot] = key;
                        vals[slot] = nextCode++;
                        if (nextCode > (1 << codeSize) && codeSize < 12) codeSize++;
                    } else {
                        emitCode(clearCode, codeSize);
                        resetTable();
                    }
                    prefix = k;
                }
            }
            emitCode(prefix, codeSize);
        }
        emitCode(eoiCode, codeSize);
        if (bitCnt > 0) emitByte(bitBuf & 0xff);
        if (blockLen > 0) chunks.push(new Uint8Array([blockLen]), block.subarray(0, blockLen));
        chunks.push(new Uint8Array(1));
        return concatUint8Arrays([new Uint8Array([minCodeSize]), ...chunks]);
    }

    async function encodeAnimatedGif(rgbaFrames, width, height, delaysCs, signal) {
        if (!rgbaFrames?.length || width <= 0 || height <= 0) {
            throw new Error('没有可编码的 GIF 视频帧');
        }
        ensureGifFrameBudget(width, height, rgbaFrames.length);
        const { palette, count } = buildMedianCutPalette(rgbaFrames, 256);
        const lut = new Int16Array(32768).fill(-1);
        function nearestColor(r, g, b) {
            const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
            const cached = lut[key];
            if (cached !== -1) return cached;
            let best = 0;
            let bestDist = 1e9;
            for (let i = 0; i < count; i++) {
                const dr = r - palette[i * 3];
                const dg = g - palette[i * 3 + 1];
                const db = b - palette[i * 3 + 2];
                const dist = dr * dr * 2 + dg * dg * 4 + db * db;
                if (dist < bestDist) {
                    bestDist = dist;
                    best = i;
                }
            }
            lut[key] = best;
            return best;
        }

        const parts = [];
        const header = new Uint8Array(13);
        header.set(asciiBytes('GIF89a'), 0);
        header[6] = width & 0xff;
        header[7] = (width >> 8) & 0xff;
        header[8] = height & 0xff;
        header[9] = (height >> 8) & 0xff;
        header[10] = 0xf7;
        header[11] = 0;
        header[12] = 49; // Pixel Aspect Ratio 1:1
        parts.push(header, palette);
        let outputBytes = header.length + palette.length + 20;

        // NETSCAPE2.0 infinite loop application extension
        parts.push(new Uint8Array([
            0x21, 0xff, 0x0b,
            0x4e, 0x45, 0x54, 0x53, 0x43, 0x41, 0x50, 0x45, 0x32, 0x2e, 0x30,
            0x03, 0x01, 0x00, 0x00, 0x00
        ]));

        const bayer = [-6, 2, 4, -4];
        const indices = new Uint8Array(width * height);
        for (let f = 0; f < rgbaFrames.length; f++) {
            if (signal?.aborted) throw createAbortError();
            if (f > 0 && f % 4 === 0) await yieldToMain();
            const rgba = rgbaFrames[f];
            const delay = Math.max(2, Math.min(65535, delaysCs[f] || 7));
            parts.push(new Uint8Array([0x21, 0xf9, 0x04, 0x04, delay & 0xff, (delay >> 8) & 0xff, 0x00, 0x00]));
            const imgDesc = new Uint8Array(10);
            imgDesc[0] = 0x2c;
            imgDesc[5] = width & 0xff;
            imgDesc[6] = (width >> 8) & 0xff;
            imgDesc[7] = height & 0xff;
            imgDesc[8] = (height >> 8) & 0xff;
            parts.push(imgDesc);

            let p = 0;
            for (let y = 0; y < height; y++) {
                const by = (y & 1) << 1;
                for (let x = 0; x < width; x++) {
                    const d = bayer[by | (x & 1)];
                    const r = Math.max(0, Math.min(255, rgba[p] + d));
                    const g = Math.max(0, Math.min(255, rgba[p + 1] + d));
                    const b = Math.max(0, Math.min(255, rgba[p + 2] + d));
                    indices[y * width + x] = nearestColor(r, g, b);
                    p += 4;
                }
            }
            const frameBytes = lzwEncodeGif(indices);
            outputBytes += 8 + 10 + frameBytes.length;
            if (outputBytes > MAX_BROWSER_GIF_OUTPUT_BYTES) {
                throw createMediaLimitError('GIF 输出超过 64 MiB 浏览器内处理上限');
            }
            parts.push(frameBytes);
        }
        parts.push(new Uint8Array([0x3b]));
        return concatUint8Arrays(parts);
    }

    async function pickH264EncoderConfig(width, height, fps, signal) {
        if (typeof VideoEncoder !== 'function' || typeof VideoEncoder.isConfigSupported !== 'function') {
            throw new Error('当前浏览器不支持 WebCodecs VideoEncoder，请改用本地 FFmpeg 命令');
        }
        const mbs = Math.ceil(width / 16) * Math.ceil(height / 16);
        const levelHex = mbs <= 3600 ? '1f' : mbs <= 8192 ? '28' : '33';
        const bitrate = Math.max(400_000, Math.min(8_000_000, Math.round(width * height * Math.max(10, fps) * 0.45)));
        const candidates = [
            `avc1.4d40${levelHex}`,
            `avc1.4200${levelHex}`,
            `avc1.6400${levelHex}`,
            'avc1.4d4015',
            'avc1.42001e'
        ];
        for (const codec of candidates) {
            if (signal?.aborted) throw createAbortError();
            const config = { codec, width, height, bitrate, framerate: fps, avc: { format: 'avc' } };
            try {
                const sup = await awaitWithTimeout(
                    VideoEncoder.isConfigSupported(config),
                    signal,
                    WEBCODECS_CONFIG_TIMEOUT_MS,
                    'WebCodecs 编码能力检测超时'
                );
                if (sup?.supported) return config;
            } catch (error) {
                if (isAbortError(error)) throw error;
            }
        }
        throw new Error('当前浏览器不支持 H.264 WebCodecs 编码，请改用本地 FFmpeg 命令');
    }

    async function trimMp4BufferInBrowser(arrayBuffer, { signal, onStage } = {}) {
        if (arrayBuffer.byteLength > MAX_BROWSER_TRIM_BYTES) {
            throw new Error('视频超过 64 MB，请改用「自动去黑边」本地 FFmpeg 命令');
        }
        const parsed = parseMp4Tracks(arrayBuffer, { maxVideoSamples: 3600 });
        const vTrack = parsed.tracks.find(track => track.handler === 'vide');
        const aTrack = parsed.tracks.find(track => track.handler === 'soun') || null;
        if (!vTrack || !vTrack.samples.length || !vTrack.codec || !vTrack.description) {
            throw new Error('当前 MP4 轨道不是可浏览器重编码的 H.264 视频，请改用本地 FFmpeg 命令');
        }
        assertSupportedVideoMetadata(vTrack, aTrack, { allowTransform: true });

        const timescale = vTrack.timescale || 1000;
        const presentationSamples = createPresentationSamples(vTrack);
        const durationSec = vTrack.duration > 0 ? vTrack.duration / timescale
            : vTrack.samples.reduce((sum, s) => sum + s.duration, 0) / timescale;

        onStage?.('detecting');
        let origW = vTrack.width;
        let origH = vTrack.height;
        let effectiveSarW = vTrack.sarWidth || 1;
        let effectiveSarH = vTrack.sarHeight || 1;
        let detector = null;
        const scanCanvasState = { canvas: null, ctx: null, copyFailed: false };

        const frameCount = await decodeVideoFramesPass(vTrack, signal, async (frame, _index, passSignal) => {
            if (!detector) {
                const { visW, visH } = readFrameVisibleBox(frame, vTrack.width, vTrack.height);
                origW = visW || vTrack.width;
                origH = visH || vTrack.height;
                if (effectiveSarW === 1 && effectiveSarH === 1
                    && frame.displayWidth > 0 && frame.displayHeight > 0
                    && origW > 0 && origH > 0) {
                    const [fw, fh] = reducePositiveRatio(frame.displayWidth * origH, frame.displayHeight * origW);
                    if (Math.abs((fw / fh) - 1) > 0.005) {
                        effectiveSarW = fw;
                        effectiveSarH = fh;
                    }
                }
                detector = createCropDetector(origW, origH, 24, 2);
            }
            await scanVideoFrameLuma(frame, origW, origH, detector, scanCanvasState, passSignal);
        }, { retrySoftwareOnTimeout: true });

        const crop = detector ? detector.finish() : { x: 0, y: 0, w: origW, h: origH, cropped: false };
        if (!crop.cropped) {
            return {
                bytes: new Uint8Array(arrayBuffer),
                mime: 'video/mp4',
                cropped: false,
                reencoded: false,
                origW,
                origH,
                crop,
                frameCount,
                durationSec
            };
        }

        onStage?.('encoding-mp4');
        const fps = durationSec > 0 ? Math.max(1, Math.round(frameCount / durationSec)) : 15;
        const encConfig = await pickH264EncoderConfig(crop.w, crop.h, fps, signal);

        const chunks = [];
        let avcC = null;
        let encError = null;
        let encodedBytes = 0;
        const encoder = new VideoEncoder({
            output: (chunk, meta) => {
                encodedBytes += chunk.byteLength;
                if (encodedBytes > MAX_BROWSER_MP4_OUTPUT_BYTES) {
                    encError ||= createMediaLimitError('MP4 输出超过 64 MiB 浏览器内处理上限');
                    return;
                }
                if (!avcC && meta?.decoderConfig?.description) {
                    const desc = meta.decoderConfig.description;
                    avcC = desc instanceof Uint8Array
                        ? desc.slice()
                        : new Uint8Array(desc instanceof ArrayBuffer ? desc : desc.buffer.slice(desc.byteOffset, desc.byteOffset + desc.byteLength));
                }
                const data = new Uint8Array(chunk.byteLength);
                chunk.copyTo(data);
                chunks.push({
                    data,
                    timestamp: chunk.timestamp,
                    duration: chunk.duration,
                    isKey: chunk.type === 'key'
                });
            },
            error: err => { encError = err; }
        });
        encoder.configure(encConfig);

        const cropCanvas = document.createElement('canvas');
        cropCanvas.width = crop.w;
        cropCanvas.height = crop.h;
        const cropCtx = cropCanvas.getContext('2d', { willReadFrequently: true });

        try {
            await decodeVideoFramesPass(vTrack, signal, async (frame, index, passSignal) => {
                if (encError) throw encError;
                const sample = presentationSamples[index] || presentationSamples[presentationSamples.length - 1];
                const fallbackDurUs = Math.round(((sample?.presentationDuration || 1) * 1e6) / timescale);
                const croppedFrame = await createCroppedVideoFrame(frame, crop, fallbackDurUs, cropCanvas, cropCtx, passSignal);
                try {
                    encoder.encode(croppedFrame, { keyFrame: index === 0 || index % Math.max(15, fps * 2) === 0 });
                } finally {
                    croppedFrame.close();
                }
                if (encoder.encodeQueueSize >= 8) await yieldToMain();
            }, { retrySoftwareOnTimeout: true });
            await awaitWithTimeout(encoder.flush(), signal, WEBCODECS_PASS_TIMEOUT_MS, 'WebCodecs 编码超时');
            if (encError) throw encError;
        } finally {
            try { if (encoder.state !== 'closed') encoder.close(); } catch (_) {}
        }

        const durationByPts = new Map(presentationSamples.map(sample => [sample.pts, sample.presentationDuration]));
        for (let i = 0; i < chunks.length; i++) {
            const sample = presentationSamples[i];
            const encodedPts = Number.isFinite(chunks[i].timestamp)
                ? Math.round((chunks[i].timestamp * timescale) / 1e6)
                : null;
            chunks[i].durationTicks = durationByPts.get(encodedPts)
                || sample?.presentationDuration
                || Math.max(1, Math.round(((chunks[i].duration || (1e6 / fps)) * timescale) / 1e6));
        }

        const mp4Bytes = buildMp4Mux({
            width: crop.w,
            height: crop.h,
            timescale,
            videoChunks: chunks,
            avcC,
            audioTrack: aTrack,
            sarWidth: effectiveSarW,
            sarHeight: effectiveSarH,
            trackMatrix: vTrack.matrix
        });
        return {
            bytes: mp4Bytes,
            mime: 'video/mp4',
            cropped: true,
            reencoded: true,
            origW,
            origH,
            crop,
            frameCount: chunks.length,
            durationSec
        };
    }

    async function decodeFramesViaVideoElement(blob, signal) {
        if (signal?.aborted) throw createAbortError();
        const blobUrl = URL.createObjectURL(blob);
        const video = document.createElement('video');
        video.muted = true;
        video.playsInline = true;
        video.setAttribute('playsinline', '');
        video.setAttribute('webkit-playsinline', '');
        video.preload = 'auto';
        video.src = blobUrl;
        try {
            await new Promise((resolve, reject) => {
                let settled = false;
                const cleanup = () => {
                    signal?.removeEventListener('abort', onAbort);
                    video.removeEventListener('loadeddata', onLoaded);
                    video.removeEventListener('canplay', onLoaded);
                    video.removeEventListener('error', onError);
                    window.clearTimeout(timer);
                };
                const finish = (fn, value) => {
                    if (settled) return;
                    settled = true;
                    cleanup();
                    fn(value);
                };
                const onAbort = () => finish(reject, createAbortError());
                const onLoaded = () => {
                    if (video.readyState >= 2) finish(resolve);
                };
                const onError = () => finish(reject, new Error('浏览器无法解码该视频'));
                const timer = window.setTimeout(() => finish(reject, createTimeoutError('视频加载超时')), 15000);
                signal?.addEventListener('abort', onAbort, { once: true });
                video.addEventListener('loadeddata', onLoaded, { once: true });
                video.addEventListener('canplay', onLoaded);
                video.addEventListener('error', onError, { once: true });
                if (signal?.aborted) onAbort();
                else if (video.readyState >= 2) finish(resolve);
                else {
                    try { video.load(); } catch (error) { finish(reject, error); }
                }
            });
            const origW = video.videoWidth;
            const origH = video.videoHeight;
            const durationSec = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
            if (!origW || !origH || !durationSec) throw new Error('无法读取视频尺寸或时长');
            const fps = 15;
            const count = Math.min(MAX_BROWSER_GIF_FRAMES, Math.max(1, Math.round(durationSec * fps)));
            ensureGifFrameBudget(origW, origH, count);
            const fullCanvas = document.createElement('canvas');
            fullCanvas.width = origW;
            fullCanvas.height = origH;
            const fullCtx = fullCanvas.getContext('2d', { willReadFrequently: true });
            if (!fullCtx) throw new Error('无法创建 2D Canvas 上下文');
            const detector = createCropDetector(origW, origH, 24, 2);
            const rawFrames = [];
            const delaysCs = [];
            const stepSec = durationSec / count;

            for (let i = 0; i < count; i++) {
                if (signal?.aborted) throw createAbortError();
                if (i > 0 && i % 4 === 0) await yieldToMain();
                const target = Math.max(0, Math.min(Math.max(0, durationSec - 0.001), i * stepSec));
                const alreadyAtTarget = video.readyState >= 2 && !video.seeking
                    && Math.abs(video.currentTime - target) < 0.0005;
                if (!alreadyAtTarget) {
                    await new Promise((resolve, reject) => {
                        let settled = false;
                        const cleanup = () => {
                            signal?.removeEventListener('abort', onAbort);
                            video.removeEventListener('seeked', onSeeked);
                            video.removeEventListener('error', onError);
                            window.clearTimeout(timer);
                        };
                        const finish = (fn, value) => {
                            if (settled) return;
                            settled = true;
                            cleanup();
                            fn(value);
                        };
                        const onAbort = () => finish(reject, createAbortError());
                        const onSeeked = () => finish(resolve);
                        const onError = () => finish(reject, new Error('视频 seek 失败'));
                        const timer = window.setTimeout(() => finish(reject, createTimeoutError('视频 seek 超时')), 6000);
                        signal?.addEventListener('abort', onAbort, { once: true });
                        video.addEventListener('seeked', onSeeked, { once: true });
                        video.addEventListener('error', onError, { once: true });
                        if (signal?.aborted) onAbort();
                        else {
                            try { video.currentTime = target; }
                            catch (error) { finish(reject, error); }
                        }
                    });
                }
                fullCtx.drawImage(video, 0, 0, origW, origH);
                const imgData = fullCtx.getImageData(0, 0, origW, origH).data;
                detector.updateFromRgba(imgData);
                rawFrames.push(new Uint8Array(imgData));
                const startCs = Math.round(i * stepSec * 100);
                const endCs = Math.round((i + 1) * stepSec * 100);
                delaysCs.push(Math.max(2, endCs - startCs));
            }

            const crop = detector.finish();
            if (crop.cropped) {
                for (let i = 0; i < rawFrames.length; i++) {
                    const src = rawFrames[i];
                    const dst = new Uint8Array(crop.w * crop.h * 4);
                    for (let y = 0; y < crop.h; y++) {
                        const sOff = ((crop.y + y) * origW + crop.x) * 4;
                        dst.set(src.subarray(sOff, sOff + crop.w * 4), y * crop.w * 4);
                    }
                    rawFrames[i] = dst;
                }
            }

            return { origW, origH, crop, rgbaFrames: rawFrames, delaysCs, durationSec };
        } finally {
            video.pause();
            video.removeAttribute('src');
            try { video.load(); } catch (_) {}
            URL.revokeObjectURL(blobUrl);
        }
    }

    async function convertMp4ToGifInBrowser(arrayBuffer, { signal, onStage } = {}) {
        if (arrayBuffer.byteLength > MAX_BROWSER_GIF_BYTES) {
            throw new Error('视频超过 32 MB，不建议直接导出 GIF');
        }
        onStage?.('detecting');
        let origW = 0;
        let origH = 0;
        let crop = null;
        let rgbaFrames = [];
        let delaysCs = [];
        let durationSec = 0;

        let usedWebCodecs = false;
        if (typeof VideoDecoder === 'function' && typeof EncodedVideoChunk === 'function') {
            try {
                const parsed = parseMp4Tracks(arrayBuffer, {
                    maxSamples: MAX_BROWSER_GIF_FRAMES,
                    maxVideoSamples: MAX_BROWSER_GIF_FRAMES,
                    includeAudio: false
                });
                const vTrack = parsed.tracks.find(track => track.handler === 'vide');
                if (vTrack?.samples?.length && vTrack.codec && vTrack.description) {
                    if (vTrack.width > 0 && vTrack.height > 0) {
                        ensureGifFrameBudget(vTrack.width, vTrack.height, vTrack.samples.length);
                    }
                    assertSupportedVideoMetadata(vTrack);
                    const timescale = vTrack.timescale || 1000;
                    const presentationSamples = createPresentationSamples(vTrack);
                    durationSec = vTrack.duration > 0 ? vTrack.duration / timescale
                        : vTrack.samples.reduce((sum, s) => sum + s.duration, 0) / timescale;

                    let detector = null;
                    const scanCanvasState = { canvas: null, ctx: null, copyFailed: false };
                    await decodeVideoFramesPass(vTrack, signal, async (frame, _index, passSignal) => {
                        if (!detector) {
                            const { visW, visH } = readFrameVisibleBox(frame, vTrack.width, vTrack.height);
                            origW = visW || vTrack.width;
                            origH = visH || vTrack.height;
                            if ((frame.displayWidth && frame.displayWidth !== origW)
                                || (frame.displayHeight && frame.displayHeight !== origH)) {
                                throw new Error('当前 MP4 使用非 1:1 像素宽高比，无法按编码像素检边');
                            }
                            detector = createCropDetector(origW, origH, 24, 2);
                        }
                        await scanVideoFrameLuma(frame, origW, origH, detector, scanCanvasState, passSignal);
                    }, { retrySoftwareOnTimeout: false });
                    crop = detector ? detector.finish() : { x: 0, y: 0, w: origW, h: origH, cropped: false };
                    ensureGifFrameBudget(crop.w, crop.h, vTrack.samples.length);

                    onStage?.('encoding-gif');
                    const cropCanvas = document.createElement('canvas');
                    cropCanvas.width = crop.w;
                    cropCanvas.height = crop.h;
                    const cropCtx = cropCanvas.getContext('2d', { willReadFrequently: true });
                    if (!cropCtx) throw new Error('无法创建 2D Canvas 上下文');
                    await decodeVideoFramesPass(vTrack, signal, async (frame, index) => {
                        const sample = presentationSamples[index] || presentationSamples[presentationSamples.length - 1];
                        cropCtx.drawImage(frame, crop.x, crop.y, crop.w, crop.h, 0, 0, crop.w, crop.h);
                        rgbaFrames.push(new Uint8Array(cropCtx.getImageData(0, 0, crop.w, crop.h).data));
                        delaysCs.push(Math.max(2, Math.round(((sample?.presentationDuration || 1) / timescale) * 100)));
                    }, { retrySoftwareOnTimeout: false });
                    if (!rgbaFrames.length) throw new Error('WebCodecs 未输出可编码的 GIF 视频帧');
                    usedWebCodecs = true;
                }
            } catch (error) {
                if (isAbortError(error) || error?.name === 'MediaLimitError'
                    || /帧数超过|样本总数过多/.test(error?.message || '')) throw error;
                console.debug('[视频嗅探] WebCodecs GIF 解码失败或超时，自动降级到 <video> + <canvas>', error);
                rgbaFrames = [];
                delaysCs = [];
                crop = null;
                origW = 0;
                origH = 0;
                durationSec = 0;
            }
        }

        if (!usedWebCodecs) {
            onStage?.('detecting');
            const decoded = await decodeFramesViaVideoElement(new Blob([arrayBuffer], { type: 'video/mp4' }), signal);
            ({ origW, origH, crop, rgbaFrames, delaysCs, durationSec } = decoded);
            onStage?.('encoding-gif');
        }

        const gifBytes = await encodeAnimatedGif(rgbaFrames, crop.w, crop.h, delaysCs, signal);
        return {
            bytes: gifBytes,
            mime: 'image/gif',
            cropped: crop.cropped,
            reencoded: true,
            decoderMode: usedWebCodecs ? 'webcodecs' : 'video-canvas',
            origW,
            origH,
            crop,
            frameCount: rgbaFrames.length,
            durationSec
        };
    }

    async function shareBlobFile(blob, filename, description) {
        try {
            if (!blob || typeof navigator === 'undefined' || typeof File === 'undefined') return 'unsupported';
            if (typeof navigator.share !== 'function') return 'unsupported';
            const file = new File([blob], filename, { type: blob.type || 'application/octet-stream' });
            if (typeof navigator.canShare === 'function' && !navigator.canShare({ files: [file] })) return 'unsupported';
            await navigator.share({ files: [file], title: filename, text: description });
            return 'shared';
        } catch (error) {
            if (isAbortError(error) || error?.name === 'AbortError') return 'cancelled';
            if (error?.name === 'NotAllowedError') return 'not-allowed';
            return 'unsupported';
        }
    }

    async function saveProcessedDownload(item, automatic = false) {
        const blob = item?.readyProcessedBlob;
        const url = item?.readyProcessedUrl;
        const filename = item?.readyProcessedName;
        if (!url || !blob) return 'missing';
        const userAgent = typeof navigator !== 'undefined' ? navigator.userAgent : '';
        const isViaLike = /Via|Quark|UCBrowser|QQBrowser|MiuiBrowser/i.test(userAgent);
        if (isViaLike) {
            const shareResult = await shareBlobFile(blob, filename, '导出处理后的媒体文件');
            if (shareResult === 'shared') {
                showToast(`已打开系统分享保存：${filename}`);
                return 'shared';
            }
            if (shareResult === 'cancelled') {
                showToast('已取消保存');
                return 'cancelled';
            }
            if (shareResult === 'not-allowed' && automatic) {
                showToast(`处理完成，请点击「保存结果」唤起系统保存：${filename}`);
                return 'needs-gesture';
            }
        }
        if (resources.get(item.url) !== item || item.readyProcessedUrl !== url) return 'stale';
        try {
            triggerAnchorDownload(url, filename);
        } catch (error) {
            console.debug('[视频嗅探] 处理结果锚点下载失败', error);
        }
        if (!automatic) showToast(`已再次触发下载：${filename}`);
        return 'downloaded';
    }

    async function exportProcessedMedia(item, mode = 'trim-mp4') {
        if (!item || item.drm || item.live) {
            showToast('该资源不支持浏览器内处理');
            return null;
        }
        if (mediaExportTasks.has(item.url)) return null;

        const controller = new AbortController();
        mediaExportTasks.set(item.url, controller);
        item.processState = 'fetching';
        item.downloadMessage = mode === 'gif'
            ? '正在读取视频并准备导出动画 GIF（自动检边去黑边，原 MP4 保留不变）…'
            : '正在读取视频并检测固定黑边（原件保留不变）…';
        scheduleRender(false);

        try {
            const maxBytes = mode === 'gif' ? MAX_BROWSER_GIF_BYTES : MAX_BROWSER_TRIM_BYTES;
            if ((item.kind === 'video' && item.size > maxBytes)
                || (item.kind === 'hls' && item.readyDownloadBlob?.size > maxBytes)) {
                throw new RangeError(`媒体超过 ${Math.ceil(maxBytes / 1024 / 1024)} MiB 浏览器内处理上限`);
            }
            let sourceBuffer;
            if (item.kind === 'hls' && item.readyDownloadBlob) {
                sourceBuffer = await item.readyDownloadBlob.arrayBuffer();
            } else {
                const fetchController = new AbortController();
                const onOuterAbort = () => fetchController.abort();
                controller.signal.addEventListener('abort', onOuterAbort, { once: true });
                let fetchTimedOut = false;
                const fetchTimer = window.setTimeout(() => {
                    fetchTimedOut = true;
                    fetchController.abort();
                }, MEDIA_EXPORT_FETCH_TIMEOUT_MS);
                try {
                    sourceBuffer = await requestMedia(item.url, '', fetchController.signal, false, maxBytes);
                } catch (error) {
                    if (fetchTimedOut && !controller.signal.aborted) {
                        throw createTimeoutError('读取视频超时，请重试或改用直接下载');
                    }
                    throw error;
                } finally {
                    window.clearTimeout(fetchTimer);
                    controller.signal.removeEventListener('abort', onOuterAbort);
                }
            }
            if (controller.signal.aborted) throw createAbortError();

            const onStage = stage => {
                item.processState = stage;
                scheduleRender(false);
            };
            const result = mode === 'gif'
                ? await convertMp4ToGifInBrowser(sourceBuffer, { signal: controller.signal, onStage })
                : await trimMp4BufferInBrowser(sourceBuffer, { signal: controller.signal, onStage });

            if (controller.signal.aborted) throw createAbortError();

            const outputName = processedOutputFilename(item, mode, result.cropped);
            const blob = new Blob([result.bytes], { type: result.mime });
            releasePreparedProcessedDownload(item);
            const blobUrl = URL.createObjectURL(blob);
            item.readyProcessedUrl = blobUrl;
            item.readyProcessedName = outputName;
            item.readyProcessedBlob = blob;

            const sizeInfo = result.cropped
                ? `${result.origW}×${result.origH} → ${result.crop.w}×${result.crop.h}（裁切 x=${result.crop.x},y=${result.crop.y}）`
                : `${result.origW}×${result.origH}（未检出固定黑边）`;
            if (mode === 'gif') {
                item.downloadMessage = `已导出 GIF：${outputName} · ${sizeInfo} · ${result.frameCount} 帧 · 256 色有损转码，原 MP4 保留不变。`;
            } else if (result.cropped) {
                item.downloadMessage = `已导出去黑边 MP4：${outputName} · ${sizeInfo} · ${result.frameCount} 帧 · H.264 有损重编码，原件保留不变。`;
            } else {
                item.downloadMessage = `未检出固定黑边（${result.origW}×${result.origH}），已保存未经重编码的原始 MP4：${outputName}（原件未改动）。`;
            }

            if (mediaExportTasks.get(item.url) === controller) mediaExportTasks.delete(item.url);
            item.processState = '';
            scheduleRender(false);

            const saveOutcome = await saveProcessedDownload(item, true);
            if (saveOutcome === 'needs-gesture') {
                item.downloadMessage += ' 请点击「保存结果」唤起系统保存/分享。';
                scheduleRender(false);
            } else if (saveOutcome === 'downloaded') {
                showToast(item.downloadMessage);
            }
            return { outputName, result, blob };
        } catch (error) {
            if (isAbortError(error)) {
                item.downloadMessage = '已取消浏览器内导出。';
            } else {
                item.downloadMessage = `浏览器内导出失败：${cleanShortText(error?.message || '未知错误', 120)}`;
            }
            showToast(item.downloadMessage);
            return null;
        } finally {
            if (mediaExportTasks.get(item.url) === controller) mediaExportTasks.delete(item.url);
            item.processState = '';
            scheduleRender(false);
        }
    }

    function fitInputName(item) {
        if (item.drm || item.live || item.downloadState) return '';
        if (item.kind === 'video' && extensionForItem(item) === 'mp4') return displayFilename(item);
        if (item.kind === 'hls' && !item.sources.has('HLS 音轨') && !item.sources.has('HLS I-Frame')
            && /\.(mp4|ts)$/i.test(item.readyDownloadName)) return item.readyDownloadName;
        return '';
    }

    function safeLocalInputName(item, name) {
        // Only local basenames, never page URLs, shell expansions or arbitrary arguments.
        return /^[a-zA-Z0-9_\u4e00-\u9fff][a-zA-Z0-9_. \u4e00-\u9fff-]*\.(mp4|ts)$/i.test(name)
            ? name : (item.kind === 'hls' && /\.ts$/i.test(name) ? 'input.ts' : 'input.mp4');
    }

    function createFitExport(item, width, height) {
        const name = fitInputName(item);
        if (!name || ![width, height].every(n => Number.isInteger(n) && n >= 16 && n <= 4096 && n % 2 === 0)) return null;
        const input = safeLocalInputName(item, name);
        const output = `${input.replace(/\.\w+$/, '')}-fit-${width}x${height}.mp4`;
        const filter = `scale=${width}:${height}:force_original_aspect_ratio=increase:force_divisible_by=2:reset_sar=1,crop=${width}:${height}`;
        const command = `ffmpeg -n -i "./${input}" -map 0:V:0 -map "0:a?" -vf "${filter}" -c:v libx264 -crf 16 -pix_fmt yuv420p -fps_mode passthrough -c:a copy -movflags +faststart "./${output}"`;
        return { input, command };
    }

    function createTrimExport(item, shell = 'powershell') {
        const name = fitInputName(item);
        if (!name || (shell !== 'powershell' && shell !== 'bash')) return null;
        const input = safeLocalInputName(item, name);
        const output = `${input.replace(/\.\w+$/, '')}-trimmed.mp4`;
        const command = shell === 'bash'
            ? `IN='./${input}'; OUT='./${output}'; CROP=$(ffmpeg -hide_banner -i "$IN" -vf 'cropdetect=limit=24:round=2:reset=0' -f null - 2>&1 | sed -n 's/.*crop=\\([0-9][0-9]*:[0-9][0-9]*:[0-9][0-9]*:[0-9][0-9]*\\).*/\\1/p' | tail -n 1); if [ -n "$CROP" ]; then ffmpeg -n -i "$IN" -map 0:V:0 -map '0:a?' -vf "crop=$CROP" -c:v libx264 -crf 16 -pix_fmt yuv420p -fps_mode passthrough -c:a copy -movflags +faststart "$OUT"; else echo '未检测到有效裁切区域' >&2; fi`
            : `$in='./${input}'; $out='./${output}'; $log=(ffmpeg -hide_banner -i $in -vf "cropdetect=limit=24:round=2:reset=0" -f null - 2>&1 | Out-String); $m=[regex]::Matches($log,'crop=(\\d+:\\d+:\\d+:\\d+)'); if($m.Count){$c=$m[$m.Count-1].Groups[1].Value; ffmpeg -n -i $in -map 0:V:0 -map "0:a?" -vf "crop=$c" -c:v libx264 -crf 16 -pix_fmt yuv420p -fps_mode passthrough -c:a copy -movflags +faststart $out}else{Write-Error '未检测到有效裁切区域'}`;
        return { input, output, shell, command };
    }

    function openTrimDialog(item) {
        const name = fitInputName(item);
        const psPlan = createTrimExport(item, 'powershell');
        const bashPlan = createTrimExport(item, 'bash');
        if (!name || !psPlan || !bashPlan) return;
        const dialog = createElement('dialog', 'vrd-dialog vrd-fit vrd-trim');
        dialog.setAttribute('closedby', 'any');
        dialog.setAttribute('aria-label', '自动去黑边');
        const close = () => {
            dialog.close?.();
            dialog.remove();
        };
        const actions = createElement('div', 'vrd-actions');
        const cancel = actionButton('取消');
        const copyPs = actionButton('复制 PowerShell 命令', true);
        const copyBash = actionButton('复制 bash/Termux 命令');
        cancel.addEventListener('click', close);
        copyPs.addEventListener('click', () => {
            close();
            copyText(psPlan.command, '已复制 PowerShell 命令，请在原件目录运行 FFmpeg');
        });
        copyBash.addEventListener('click', () => {
            close();
            copyText(bashPlan.command, '已复制 bash/Termux 命令，请在原件目录运行 FFmpeg');
        });
        if (canProcessMp4InBrowser(item)) {
            const directTrim = actionButton('浏览器直接去黑边下载');
            directTrim.addEventListener('click', () => {
                close();
                void exportProcessedMedia(item, 'trim-mp4');
            });
            actions.append(cancel, directTrim, copyPs, copyBash);
        } else {
            actions.append(cancel, copyPs, copyBash);
        }
        const instructions = createElement('p', '',
            `先保存原件${psPlan.input === name ? '，确认文件名为' : '并重命名为'} ${psPlan.input}，在该目录运行命令。输出另存为 ${psPlan.output}（-n 禁止覆盖已有文件）。`
        );
        dialog.append(
            createElement('strong', '', '自动去黑边 · 本地 FFmpeg 8+'),
            createElement('p', '', '仅用于去除视频源帧自带的固定黑边（先以 cropdetect=limit=24:round=2:reset=0 检测，再按最后一次检测结果裁切）。若是外部播放器比例留空，请在对应播放器内切换缩放或改用「适配外部播放器」。'),
            instructions,
            createElement('p', '', '视频将经 H.264 有损重编码，耗时耗电；暗场景边缘可能被误裁。音轨如有则直接复制，始终保留并绝不覆盖原件；命令为纯本地脚本，不含页面 URL、Referer 或凭据。'),
            actions
        );
        installDialogLightDismiss(dialog);
        dialog.addEventListener('close', () => dialog.remove());
        ui.shadow.append(dialog);
        if (typeof dialog.showModal === 'function') dialog.showModal();
        else dialog.setAttribute('open', '');
    }

    function openFitDialog(item) {
        const name = fitInputName(item);
        if (!name) return;
        const dialog = createElement('dialog', 'vrd-dialog vrd-fit');
        dialog.setAttribute('closedby', 'any');
        dialog.setAttribute('aria-label', '适配外部播放器');
        const fields = createElement('div', 'vrd-actions');
        const dimensions = ['宽', '高'].map(text => {
            const label = createElement('label', '', text);
            const input = createElement('input');
            Object.assign(input, { type: 'number', inputMode: 'numeric', required: true, min: '16', max: '4096', step: '2' });
            label.append(input);
            fields.append(label);
            return input;
        });
        const actions = createElement('div', 'vrd-actions');
        const cancel = actionButton('取消');
        const copy = actionButton('复制 FFmpeg 命令', true);
        const getPlan = () => createFitExport(item, ...dimensions.map(input => input.valueAsNumber));
        const close = () => {
            dialog.close?.();
            dialog.remove();
        };
        cancel.addEventListener('click', close);
        copy.addEventListener('click', () => {
            const plan = getPlan();
            if (!plan) return;
            close();
            copyText(plan.command, '已复制，请在原件目录运行 FFmpeg');
        });
        actions.append(cancel, copy);
        const instructions = createElement('p');
        const update = () => {
            const plan = getPlan();
            copy.disabled = !plan;
            instructions.textContent = plan
                ? `先保存原件${plan.input === name ? '，确认文件名为' : '并重命名为'} ${plan.input}，在该目录运行命令。`
                : '请输入 16 至 4096 的偶数，例如 552 × 428。';
        };
        fields.addEventListener('input', update);
        update();
        dialog.append(createElement('strong', '', '适配外部播放器 · 本地 FFmpeg 8+'),
            createElement('p', '', '仅用于播放器等比留空。输入播放区域的宽和高（像素，含黑边，不含工具栏）。'),
            fields, instructions,
            createElement('p', '', '等比缩放后居中裁切，左右留空时会裁掉上下画面。视频有损重编码，耗时耗电；音轨复制，另存 MP4，不覆盖原件。'),
            actions);
        installDialogLightDismiss(dialog);
        dialog.addEventListener('close', () => dialog.remove());
        ui.shadow.append(dialog);
        if (typeof dialog.showModal === 'function') dialog.showModal();
        else dialog.setAttribute('open', '');
    }

    function createFfmpegCommand(item) {
        const outputBase = sanitizeFilename(displayFilename(item).replace(/\.(?:m3u8|mpd)$/i, ''), 'video');
        const ref = safeReferrer(item);
        const referer = ref ? ` -referer ${quoteCommandArgument(ref)}` : '';
        return `ffmpeg -hide_banner${referer} -i ${quoteCommandArgument(item.url)} -map 0 -c copy ${quoteCommandArgument(`${outputBase}.mp4`)}`;
    }

    function quoteCommandArgument(value) {
        return `"${String(value).replace(/"/g, '\\"')}"`;
    }

    async function copyText(text, successMessage) {
        let copied = false;
        try {
            if (typeof GM_setClipboard === 'function') {
                try { GM_setClipboard(text, 'text'); copied = true; } catch (_) {}
            }
            if (!copied && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
                try { await navigator.clipboard.writeText(text); copied = true; } catch (_) {}
            }
            if (!copied) {
                const textarea = document.createElement('textarea');
                textarea.value = text;
                textarea.setAttribute('readonly', '');
                textarea.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
                document.documentElement.append(textarea);
                textarea.focus();
                textarea.select();
                try { textarea.setSelectionRange(0, text.length); } catch (_) {}
                try { copied = document.execCommand('copy'); } catch (_) { copied = false; }
                textarea.remove();
                if (!copied) throw new Error('execCommand failed');
            }
            showToast(successMessage);
        } catch (_) {
            // 最终兜底：尝试通过 prompt 让用户手动复制
            try {
                const ok = window.prompt('复制失败，请手动复制：', text);
                if (ok !== null) showToast('已尝试手动复制');
                else showToast('复制失败，请手动复制链接');
            } catch (_) {
                showToast('复制失败，请手动复制链接');
            }
        }
    }

    function showToast(message) {
        if (!IS_TOP_FRAME || !ui) return;
        ui.shadow.querySelector('.vrd-toast')?.remove();
        const toast = createElement('div', 'vrd-toast', message);
        toast.setAttribute('role', 'status');
        ui.liveRegion.textContent = message;
        if (ui.dialog.open) {
            toast.dataset.inDialog = 'true';
            ui.dialog.append(toast);
        } else {
            ui.shadow.append(toast);
        }
        window.setTimeout(() => toast.remove(), 3600);
    }

    function registerMenuCommands() {
        if (typeof GM_registerMenuCommand !== 'function') return;
        GM_registerMenuCommand('打开视频资源面板', openDialog);
        GM_registerMenuCommand('重新扫描视频资源', () => {
            scanDocument();
            openDialog();
        });
        GM_registerMenuCommand('清空视频资源列表', () => {
            clearAllResources();
        });
    }
})();
