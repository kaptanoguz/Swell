/**
 * Runs inside the X page (isolated world). Adds a download button to every
 * post that has media, reports the signed-in profile, and scans for bulk downloads.
 */
const { ipcRenderer } = require('electron');

const states = new Map(); // tweetId -> { state, progress }
let strings = { download: 'Download', downloading: 'Downloading', downloaded: 'Downloaded', failed: 'Failed' };

const MEDIA = '[aria-label="Video"], img[src*="pbs.twimg.com/media/"], img[src*="pbs.twimg.com/amplify_video_thumb"], [data-testid="videoPlayer"], [data-testid="videoComponent"], [data-testid="tweetPhoto"], [data-testid="previewInterstitial"], [data-testid="playButton"], a[href*="/video/"], a[href*="/photo/"], video';
const VIDEO = '[aria-label="Video"], img[src*="amplify_video_thumb"], [data-testid="videoPlayer"], [data-testid="videoComponent"], [data-testid="previewInterstitial"], [data-testid="playButton"], a[href*="/video/"], video';
const SVG = (inner) => `<svg viewBox="0 0 24 24" width="18.75" height="18.75" aria-hidden="true">${inner}</svg>`;
const ICONS = {
    idle: SVG('<path d="M12 3.5v11M7.25 10.25 12 15l4.75-4.75M4.5 19.5h15" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/>'),
    done: SVG('<path d="M5.5 12.5l4.25 4.25L18.5 8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>'),
    failed: SVG('<circle cx="12" cy="12" r="8.25" fill="none" stroke="currentColor" stroke-width="1.75"/><path d="M12 7.75v5" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"/><circle cx="12" cy="16" r="1.1" fill="currentColor"/>'),
    ring: (p) => SVG(`<circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-opacity=".22" stroke-width="2"/><circle class="swell-arc" cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" pathLength="100" stroke-dasharray="${p === null ? '28 100' : `${Math.max(3, p * 100)} 100`}" transform="rotate(-90 12 12)"/>`),
};

const STYLE = `
.swell-action { display: flex; align-items: center; justify-content: flex-start; }
.swell-btn {
    width: 34.75px; height: 34.75px; margin-left: -8px; border: 0; padding: 0;
    display: grid; place-items: center; border-radius: 9999px; background: transparent;
    color: var(--swell-ink, rgb(113, 118, 123)); cursor: pointer;
    transition: background-color .2s, color .2s;
}
.swell-btn:hover { color: rgb(29, 155, 240); background: rgba(29, 155, 240, .1); }
.swell-btn:focus-visible { outline: 2px solid rgb(29, 155, 240); outline-offset: 1px; }
.swell-btn[data-state="queued"], .swell-btn[data-state="downloading"] { color: rgb(29, 155, 240); }
.swell-btn[data-state="done"] { color: rgb(0, 186, 124); }
.swell-btn[data-state="done"]:hover { background: rgba(0, 186, 124, .1); }
.swell-btn[data-state="failed"] { color: rgb(244, 33, 46); }
.swell-btn[data-state="failed"]:hover { background: rgba(244, 33, 46, .1); }
.swell-btn[data-indeterminate] .swell-arc { animation: swell-spin .9s linear infinite; transform-origin: 12px 12px; }
.swell-btn .swell-arc { transition: stroke-dasharray .25s; }
@keyframes swell-spin { from { transform: rotate(-90deg); } to { transform: rotate(270deg); } }
`;

// ---- posts ---------------------------------------------------------------

function statusLink(article) {
    const time = article.querySelector('time');
    const link = time && time.closest('a[href*="/status/"]');
    if (link) return link.href;
    const any = [...article.querySelectorAll('a[href*="/status/"]')].find((a) => !/\/(photo|video|analytics)\b/.test(a.href));
    return any ? any.href : null;
}

const tweetIdOf = (url) => (url && url.match(/\/status\/(\d+)/) || [])[1];

function imagesOf(article, id) {
    return [...article.querySelectorAll(`a[href*="/status/${id}/photo/"] img[src*="pbs.twimg.com/media/"]`)].map((img) => img.src);
}

function render(button) {
    const s = states.get(button.dataset.id) || { state: 'idle' };
    const state = s.state === 'preparing' ? 'queued' : s.state;
    if (button.dataset.state === state && button.dataset.p === String(s.progress)) return;
    button.dataset.state = state;
    button.dataset.p = String(s.progress);
    button.toggleAttribute('data-indeterminate', state === 'queued' || (state === 'downloading' && !s.progress));
    if (state === 'queued' || state === 'downloading') {
        const p = state === 'downloading' && s.progress ? s.progress : null;
        const dash = p === null ? '28 100' : `${Math.max(3, p * 100)} 100`;
        const arc = button.querySelector('.swell-arc');
        if (arc) arc.setAttribute('stroke-dasharray', dash);
        else button.innerHTML = ICONS.ring(p);
        button.title = strings.downloading;
    } else {
        button.innerHTML = ICONS[state] || ICONS.idle;
        button.title = state === 'done' ? strings.downloaded : state === 'failed' ? strings.failed : strings.download;
    }
    button.setAttribute('aria-label', button.title);
}

let cachedInk = null;

function decorate(article, inkColor) {
    if (article.querySelector('.swell-btn')) return;
    if (!article.querySelector(MEDIA)) return;
    const bar = article.querySelector('[data-engagement-action]')?.closest('div[role="group"]')
        || [...article.querySelectorAll('div[role="group"]')].pop()
        || article.querySelector('[data-testid="reply"]')?.closest('div[role="group"], div')?.parentElement;
    const url = statusLink(article);
    const id = tweetIdOf(url);
    if (!bar || !id) return;

    if (inkColor) bar.style.setProperty('--swell-ink', inkColor);

    const wrap = document.createElement('div');
    wrap.className = 'swell-action';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'swell-btn';
    button.dataset.id = id;
    button.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const s = states.get(id);
        if (s && (s.state === 'queued' || s.state === 'preparing' || s.state === 'downloading')) return;
        ipcRenderer.sendToHost('download', { url, images: imagesOf(article, id) });
    });
    wrap.appendChild(button);
    bar.appendChild(wrap);
    render(button);
}

let scanTimer = null;
let scanRaf = 0;

function scan() {
    scanTimer = null;
    scanRaf = 0;
    let passInk = null;
    document.querySelectorAll('article').forEach((article) => {
        if (article.querySelector('.swell-btn')) return;
        if (!passInk) {
            const reply = article.querySelector('div[role="group"] [data-testid="reply"], [data-engagement-action="reply"] button');
            if (reply) passInk = cachedInk = getComputedStyle(reply).color;
        }
        decorate(article, passInk || cachedInk);
    });
}

function scheduleScan() {
    if (scanTimer || scanRaf) return;
    scanTimer = setTimeout(() => {
        scanTimer = null;
        scanRaf = requestAnimationFrame(scan);
    }, 150);
}

function hasRelevantNodes(mutations) {
    for (const m of mutations) {
        for (const node of m.addedNodes) {
            if (node.nodeType === 1 && !node.classList?.contains('swell-action')) return true;
        }
    }
    return false;
}

// ---- profile -------------------------------------------------------------

let lastProfile = '';
function reportProfile() {
    if (document.hidden) return;
    const button = document.querySelector('[data-testid="SideNav_AccountSwitcher_Button"]');
    if (!button) return;
    // When X's sidebar is collapsed the button shows only the avatar, so read attributes, not text.
    const container = button.querySelector('[data-testid^="UserAvatar-Container-"]');
    const profileLink = document.querySelector('[data-testid="AppTabBar_Profile_Link"]');
    const texts = [...button.querySelectorAll('span')].map((s) => s.textContent.trim()).filter(Boolean);
    const username = (container && container.dataset.testid.slice('UserAvatar-Container-'.length))
        || (profileLink?.getAttribute('href')?.slice(1))
        || (texts.find((s) => s.startsWith('@')) || '').slice(1);
    if (!/^\w{1,15}$/.test(username)) return;
    const img = button.querySelector('img');
    const profile = {
        username,
        displayName: texts.find((s) => !s.startsWith('@')) || (img && img.alt) || username,
        avatarUrl: img ? img.src.replace('_normal.', '_x96.') : null,
    };
    const key = JSON.stringify(profile);
    if (key === lastProfile) return;
    lastProfile = key;
    ipcRenderer.sendToHost('profile', profile);
}

// ---- bulk ----------------------------------------------------------------

function visibleVideoPosts() {
    const urls = [];
    document.querySelectorAll('article').forEach((article) => {
        if (!article.querySelector(VIDEO)) return;
        const url = statusLink(article);
        if (url && !urls.includes(url)) urls.push(url);
    });
    return urls;
}

let bulk = null;
async function runBulk() {
    const seen = new Set();
    let idle = 0;
    bulk = { stop: false };
    const me = bulk;
    while (!me.stop && idle < 8) {
        const fresh = visibleVideoPosts().filter((u) => !seen.has(u));
        fresh.forEach((u) => seen.add(u));
        if (fresh.length) ipcRenderer.sendToHost('bulk:found', fresh);
        const before = window.scrollY;
        window.scrollBy({ top: window.innerHeight * 0.85, behavior: 'smooth' });
        await new Promise((r) => setTimeout(r, 1800));
        idle = fresh.length || window.scrollY !== before ? 0 : idle + 1;
    }
    if (bulk === me) bulk = null;
    ipcRenderer.sendToHost('bulk:done', seen.size);
}

// ---- host messages -------------------------------------------------------

ipcRenderer.on('swell:config', (_e, config) => {
    strings = { ...strings, ...config.strings };
    states.clear();
    for (const [id, s] of Object.entries(config.states || {})) states.set(id, s);
    document.querySelectorAll('.swell-btn').forEach(render);
});

ipcRenderer.on('swell:state', (_e, { id, state, progress }) => {
    states.set(id, { state, progress });
    document.querySelectorAll(`.swell-btn[data-id="${CSS.escape(String(id))}"]`).forEach(render);
});

ipcRenderer.on('swell:bulk-scan', () => ipcRenderer.sendToHost('bulk:visible', visibleVideoPosts()));
ipcRenderer.on('swell:bulk-start', () => { if (!bulk) runBulk(); });
ipcRenderer.on('swell:bulk-stop', () => { if (bulk) bulk.stop = true; });

// ---- boot ----------------------------------------------------------------

window.addEventListener('DOMContentLoaded', () => {
    const style = document.createElement('style');
    style.textContent = STYLE;
    document.head.appendChild(style);

    new MutationObserver((mutations) => {
        if (hasRelevantNodes(mutations)) scheduleScan();
    }).observe(document.body, { childList: true, subtree: true });
    scan();
    setInterval(scan, 2000);
    reportProfile();
    setInterval(reportProfile, 4000);
});

// Dropping a post link anywhere on the page downloads it (except into text fields).
const editable = (el) => el && (el.isContentEditable || /^(INPUT|TEXTAREA)$/.test(el.tagName) || el.closest?.('[contenteditable="true"]'));
window.addEventListener('dragover', (e) => {
    if (!editable(e.target) && [...e.dataTransfer.types].some((t) => t === 'text/uri-list' || t === 'text/plain')) e.preventDefault();
}, true);
window.addEventListener('drop', (e) => {
    if (editable(e.target)) return;
    const text = e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain');
    if (!/\/status\/\d+/.test(text)) return;
    e.preventDefault();
    e.stopPropagation();
    ipcRenderer.sendToHost('drop', text);
}, true);
