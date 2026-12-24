// Verifies X/React-style removal of the userscript host no longer hides the Via FAB.
const assert = require('node:assert/strict');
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

async function main() {
    const browser = await puppeteer.launch({
        executablePath: process.env.BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
    });
    try {
        const page = await browser.newPage();
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2.75, isMobile: true, hasTouch: true });
        await page.setUserAgent('Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/110.0.5481.154 Mobile Safari/537.36 Via/7.6.1');
        await page.setRequestInterception(true);
        page.on('request', req => {
            if (req.url() === 'https://page.test/') return req.respond({ contentType: 'text/html', body: '<body><main>fixture</main></body>' });
            return req.abort();
        });
        await page.evaluateOnNewDocument(fs.readFileSync(path.join(__dirname, '..', '视频资源嗅探下载.user.js'), 'utf8'));
        await page.goto('https://page.test/');
        await page.waitForFunction(() => document.querySelector('[data-video-resource-sniffer]'));

        for (let i = 0; i < 3; i++) {
            await page.evaluate(() => document.querySelector('[data-video-resource-sniffer]').remove());
            await page.waitForFunction(() => document.querySelector('[data-video-resource-sniffer]'));
        }
        const version = await page.evaluate(() => document.querySelector('[data-video-resource-sniffer]').dataset.version);
        assert.equal(version, '1.2.13');

        const rect = await page.evaluate(() => document.querySelector('[data-video-resource-sniffer]').getBoundingClientRect().toJSON());
        assert.ok(rect.width > 0 && rect.height > 0, 'FAB host must be visible');
        await page.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2);
        await wait(250);

        const cdp = await page.target().createCDPSession();
        const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
        const htmlNode = root.children.find(node => node.nodeName === 'HTML');
        const bodyNode = htmlNode.children.find(node => node.nodeName === 'BODY');
        const hostNode = bodyNode?.children.find(node => node.attributes?.includes('data-video-resource-sniffer'));
        assert.ok(hostNode?.shadowRoots?.[0]?.nodeId, 'closed Shadow DOM host missing');
        const { object } = await cdp.send('DOM.resolveNode', { nodeId: hostNode.shadowRoots[0].nodeId });
        const { result, exceptionDetails } = await cdp.send('Runtime.callFunctionOn', {
            objectId: object.objectId,
            functionDeclaration: 'function(){ return this.querySelector(".vrd-dialog")?.open === true; }',
            returnByValue: true
        });
        if (exceptionDetails) throw new Error(exceptionDetails.exception.description);
        assert.equal(result.value, true, 'FAB click must open the dialog after host remount');
        assert.deepEqual(errors, []);
        console.log('[PASS] Via FAB survives three X/React-style host removals, reports v1.2.13, and opens the closed-shadow dialog');
        console.log('ALL UI PERSISTENCE REGRESSION CHECKS PASSED');
    } finally {
        await browser.close();
    }
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
