'use strict';

const api = window.svu;
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const ACTIVE = new Set(['queued', 'preparing', 'downloading']);
const X_HOME = 'https://x.com/home';
const X_LOGIN = 'https://x.com/i/flow/login';

const state = {
    view: 'browse',
    lang: 'en',
    t: (k) => k,
    settings: {},
    accounts: { accounts: [], activePartition: null },
    engine: {},
    jobs: new Map(),
    selected: null,
    webview: null,
    partition: null,
    url: '',
    bulk: null,
    bulkVisible: [],
};
const t = (key, vars) => state.t(key, vars);

// ---- strings & icons ------------------------------------------------------

function setLanguage(lang) {
    state.lang = lang;
    state.t = I18N.translator(lang);
    document.documentElement.lang = lang;
    document.documentElement.dir = I18N.isRTL(lang) ? 'rtl' : 'ltr';
}

function applyStrings(root = document) {
    $$('[data-i18n]', root).forEach((el) => { el.textContent = t(el.dataset.i18n); });
    $$('[data-i18n-title]', root).forEach((el) => {
        el.title = t(el.dataset.i18nTitle);
        el.setAttribute('aria-label', el.title);
    });
    $$('[data-i18n-placeholder]', root).forEach((el) => { el.placeholder = t(el.dataset.i18nPlaceholder); });
}

function fillIcons(root = document) {
    $$('[data-icon]', root).forEach((el) => {
        if (!el.querySelector('svg')) el.insertAdjacentHTML('afterbegin', Icons.svg(el.dataset.icon));
    });
}

// ---- formatting -------------------------------------------------------------

const fmt = {
    unit(value, unit, digits) {
        return new Intl.NumberFormat(state.lang, { style: 'unit', unit, unitDisplay: 'short', maximumFractionDigits: digits }).format(value);
    },
    bytes(n, perSecond = false) {
        if (!n && n !== 0) return '';
        const [div, unit] = n >= 1e9 ? [1e9, 'gigabyte'] : n >= 1e6 ? [1e6, 'megabyte'] : [1e3, 'kilobyte'];
        const v = n / div;
        return fmt.unit(v, perSecond ? `${unit}-per-second` : unit, v < 10 ? 1 : 0);
    },
    duration(sec) {
        if (sec < 60) return fmt.unit(Math.max(1, Math.round(sec)), 'second', 0);
        if (sec < 3600) return fmt.unit(Math.round(sec / 60), 'minute', 0);
        return fmt.unit(sec / 3600, 'hour', 1);
    },
    when(ts) {
        const d = new Date(ts);
        const today = new Date().toDateString() === d.toDateString();
        return new Intl.DateTimeFormat(state.lang, today ? { timeStyle: 'short' } : { dateStyle: 'medium' }).format(d);
    },
};

// ---- window chrome -------------------------------------------------------------

function buildTrafficLights(el) {
    const glyph = (d, fill) => `<svg viewBox="0 0 8 8"><path d="${d}" ${fill ? 'fill="currentColor"' : 'fill="none" stroke="currentColor" stroke-width="1.1" stroke-linecap="round"'}/></svg>`;
    el.innerHTML = `
        <button class="tl tl-close" data-action="close" aria-label="Close">${glyph('M2.2 2.2l3.6 3.6M5.8 2.2 2.2 5.8')}</button>
        <button class="tl tl-min" data-action="minimize" aria-label="Minimize">${glyph('M1.6 4h4.8')}</button>
        <button class="tl tl-max" data-action="maximize" aria-label="Zoom">${glyph('M2 6V3.1L4.9 6ZM6 2v2.9L3.1 2Z', true)}</button>`;
    el.addEventListener('click', (e) => {
        const b = e.target.closest('[data-action]');
        if (b) api.invoke('window:control', b.dataset.action);
    });
}

// ---- views --------------------------------------------------------------------

function switchView(view) {
    state.view = view;
    $$('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${view}`));
    $$('.sidebar [data-view]').forEach((b) => b.classList.toggle('selected', b.dataset.view === view));
    updateToolbar();
    if (view === 'downloads') $('#view-downloads').focus({ preventScroll: true });
}

const isStatusPage = (u) => /^https:\/\/(?:x|twitter)\.com\/[^/]+\/status\/\d+/.test(u);
const isTimelinePage = (u) => {
    const m = /^https:\/\/(?:x|twitter)\.com(\/[^?#]*)?/.exec(u);
    if (!m || isStatusPage(u)) return false;
    return !/^\/(i\/|login|logout|messages|settings|notifications|compose|jobs|premium|tos|privacy)/.test(m[1] || '/');
};

function updateToolbar() {
    const conditions = {
        'post-download': () => isStatusPage(state.url),
        'bulk-button': () => isTimelinePage(state.url) && !state.bulk,
        'bulk-run': () => !!state.bulk,
    };
    $$('.toolbar [data-show]').forEach((el) => {
        const extra = conditions[el.id];
        el.hidden = el.dataset.show !== state.view || (extra ? !extra() : false);
    });
    const wv = state.webview;
    const ready = wv && wv.dataset.ready;
    $('#nav-back').disabled = !(ready && wv.canGoBack());
    $('#nav-forward').disabled = !(ready && wv.canGoForward());
}

// ---- webview ---------------------------------------------------------------------

function mountWebview(partition, url = X_HOME) {
    if (state.bulk) stopBulk();
    const host = $('#webview-host');
    host.textContent = '';
    const wv = document.createElement('webview');
    wv.setAttribute('partition', partition);
    wv.setAttribute('allowpopups', '');
    wv.setAttribute('src', url);
    host.appendChild(wv);
    state.webview = wv;
    state.partition = partition;
    state.url = url;

    const loadBar = $('#load-bar');
    wv.addEventListener('did-start-loading', () => {
        loadBar.className = 'load-bar';
        void loadBar.offsetWidth;
        loadBar.className = 'load-bar loading';
    });
    wv.addEventListener('did-stop-loading', () => { loadBar.className = 'load-bar done'; });
    wv.addEventListener('dom-ready', () => {
        wv.dataset.ready = '1';
        sendGuestConfig();
        updateToolbar();
    });
    const navigated = (e) => {
        if (e.isMainFrame === false) return;
        state.url = e.url;
        if (state.bulk) stopBulk();
        updateToolbar();
    };
    wv.addEventListener('did-navigate', navigated);
    wv.addEventListener('did-navigate-in-page', navigated);
    wv.addEventListener('ipc-message', onGuestMessage);
}

function guest(channel, payload) {
    const wv = state.webview;
    if (wv && wv.dataset.ready) wv.send(channel, payload);
}

function guestState(job) {
    if (job.status === 'done') return 'done';
    if (job.status === 'failed') return 'failed';
    if (job.status === 'downloading') return 'downloading';
    if (ACTIVE.has(job.status)) return 'queued';
    return 'idle';
}

function sendGuestConfig() {
    const states = {};
    [...state.jobs.values()].sort((a, b) => a.createdAt - b.createdAt).forEach((j) => {
        states[j.tweetId] = { state: guestState(j), progress: j.progress || 0 };
    });
    guest('svu:config', {
        strings: { download: t('download'), downloading: t('statusPreparing'), downloaded: t('alreadyDownloaded'), failed: t('errGeneric') },
        states,
    });
}

function onGuestMessage(e) {
    const payload = e.args[0];
    switch (e.channel) {
        case 'download': enqueue([{ url: payload.url, images: payload.images }], { source: 'feed' }); break;
        case 'profile': api.invoke('accounts:profile', state.partition, payload); break;
        case 'drop': enqueueText(payload); break;
        case 'bulk:visible': showVisibleCount(payload); break;
        case 'bulk:found': bulkFound(payload); break;
        case 'bulk:done': bulkDone(); break;
        default: break;
    }
}

// ---- enqueueing ------------------------------------------------------------------------

async function enqueue(items, { source, force = false } = {}) {
    const results = await api.invoke('jobs:enqueue', items, { force });
    reportResults(results, items, source);
    return results;
}

function enqueueText(text) {
    const posts = Links.findPosts(text || '');
    if (!posts.length) {
        hud(t('notAPost'));
        return false;
    }
    enqueue(posts.map((p) => ({ url: p.url })), { source: 'link' });
    return true;
}

function reportResults(results, items = [], source) {
    results.forEach((r, i) => {
        if (r.status !== 'duplicate') return;
        const post = Links.parsePost(r.url || items[i]?.url);
        if (post) guest('svu:state', { id: post.id, state: 'done', progress: 1 });
    });
    const showDownloads = { label: t('show'), run: () => switchView('downloads') };

    if (results.length === 1) {
        const [r] = results;
        if (r.status === 'queued' && source !== 'feed' && state.view !== 'downloads') hud(t('added'), [showDownloads]);
        else if (r.status === 'duplicate') {
            const item = { ...(items[0] || {}), url: r.url || items[0]?.url };
            hud(t('alreadyDownloaded'), [
                { label: t('show'), run: () => api.invoke('file:reveal', r.file) },
                { label: t('downloadAgain'), run: () => enqueue([item], { source, force: true }) },
            ]);
        } else if (r.status === 'active') hud(t('alreadyDownloading'));
        else if (r.status === 'invalid') hud(t('notAPost'));
        return;
    }
    const queued = results.filter((r) => r.status === 'queued').length;
    if (queued) hud(queued === 1 ? t('added') : t('addedMany', { n: queued }), state.view === 'downloads' ? [] : [showDownloads]);
    else if (results.some((r) => r.status === 'duplicate')) hud(t('alreadyDownloaded'));
    else if (results.some((r) => r.status === 'active')) hud(t('alreadyDownloading'));
}

// ---- link field -----------------------------------------------------------------------------

function setupLinkField() {
    const form = $('#link-form');
    const input = $('#link-input');
    const go = $('#link-go');

    const sync = () => { go.hidden = !input.value.trim(); };
    const reject = () => {
        form.classList.remove('shake');
        void form.offsetWidth;
        form.classList.add('shake');
        hud(t('notAPost'));
    };
    const submit = (text) => {
        const posts = Links.findPosts(text);
        if (!posts.length) return reject();
        enqueue(posts.map((p) => ({ url: p.url })), { source: 'link' });
        input.value = '';
        sync();
        input.blur();
    };

    input.addEventListener('input', sync);
    form.addEventListener('submit', (e) => {
        e.preventDefault();
        if (input.value.trim()) submit(input.value);
    });
    // Pasting a post link into the empty field downloads it straight away.
    input.addEventListener('paste', (e) => {
        const text = e.clipboardData.getData('text');
        if (input.value.trim() || !Links.findPosts(text).length) return;
        e.preventDefault();
        submit(text);
    });
    input.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            input.value = '';
            sync();
            input.blur();
            hideSuggestion();
        }
    });

    $('#suggestion-download').addEventListener('click', () => {
        const posts = state.suggestion || [];
        hideSuggestion();
        if (posts.length) enqueue(posts.map((p) => ({ url: p.url })), { source: 'link' });
    });
    $('#suggestion-dismiss').addEventListener('click', hideSuggestion);
}

let suggestionTimer = null;
function showSuggestion(posts) {
    state.suggestion = posts;
    const first = posts[0].url.replace(/^https:\/\//, '');
    $('#suggestion-url').textContent = posts.length > 1 ? `${first}  +${posts.length - 1}` : first;
    $('#suggestion').hidden = false;
    clearTimeout(suggestionTimer);
    suggestionTimer = setTimeout(hideSuggestion, 15000);
}
function hideSuggestion() {
    state.suggestion = null;
    $('#suggestion').hidden = true;
}

// ---- downloads list ----------------------------------------------------------------------------

const ERROR_KEYS = { login: 'errLogin', unavailable: 'errUnavailable', noMedia: 'errNoMedia', network: 'errNetwork', engine: 'errEngine' };
const handleOf = (job) => (job.user && job.user !== 'i' ? `@${job.user}` : '');

function titleOf(job) {
    return job.title || job.uploader || handleOf(job) || job.url.replace(/^https:\/\//, '');
}

function metaOf(job) {
    switch (job.status) {
        case 'queued': return t('statusQueued');
        case 'preparing': return t('statusPreparing');
        case 'downloading': {
            const parts = [];
            if (job.part) parts.push(t('part', { i: job.part.i, n: job.part.n }));
            if (job.total) parts.push(`${fmt.bytes(job.downloaded)} / ${fmt.bytes(job.total)}`);
            else if (job.downloaded) parts.push(fmt.bytes(job.downloaded));
            if (job.speed) parts.push(fmt.bytes(job.speed, true));
            if (job.eta) parts.push(t('timeLeft', { t: fmt.duration(job.eta) }));
            return parts.join(' — ') || t('statusPreparing');
        }
        case 'done': {
            const parts = [];
            if (job.duplicate) parts.push(t('alreadyDownloaded'));
            if (handleOf(job)) parts.push(handleOf(job));
            if (job.kind === 'photo') parts.push(job.files.length === 1 ? t('photo') : t('photos', { n: job.files.length }));
            if (job.size) parts.push(fmt.bytes(job.size));
            if (job.finishedAt) parts.push(fmt.when(job.finishedAt));
            return parts.join(' · ');
        }
        case 'failed': return t(ERROR_KEYS[job.error] || 'errGeneric');
        case 'canceled': return t('statusCanceled');
        default: return '';
    }
}

function rowHTML(job) {
    const thumb = job.thumbnail
        ? `<img src="${esc(job.thumbnail)}" alt="" loading="lazy" draggable="false">`
        : Icons.svg(job.kind === 'photo' ? 'photo' : 'film');
    const count = job.status === 'done' && job.files.length > 1 ? `<span class="dl-count num">${job.files.length}</span>` : '';
    const active = ACTIVE.has(job.status);
    const bar = active
        ? `<div class="dl-bar${job.status === 'downloading' && job.progress ? '' : ' indeterminate'}"><span style="width:${job.status === 'downloading' ? Math.round(job.progress * 1000) / 10 : 30}%"></span></div>`
        : '';
    let action = '';
    if (active) action = `<button class="dl-act" data-act="cancel" title="${esc(t('cancel'))}">${Icons.svg('xmark')}</button>`;
    else if (job.status === 'done') action = `<button class="dl-act" data-act="reveal" title="${esc(t('showInFolder'))}">${Icons.svg('magnifier')}</button>`;
    else action = `<button class="dl-act" data-act="retry" title="${esc(t('retry'))}">${Icons.svg('retry')}</button>`;
    const metaTitle = job.status === 'failed' && job.errorDetail ? ` title="${esc(job.errorDetail)}"` : '';

    const playAttrs = job.status === 'done' && job.files.length
        ? ` data-act="play" title="${esc(t(job.kind === 'photo' ? 'view' : 'play'))}"` : '';
    return `
        <div class="dl-thumb"${playAttrs}>${thumb}${count}</div>
        <div class="dl-body">
            <div class="dl-title">${esc(titleOf(job))}</div>
            ${bar}
            <div class="dl-meta num${job.status === 'failed' ? ' error' : ''}"${metaTitle}>${esc(metaOf(job))}</div>
        </div>
        <div class="dl-actions">${action}</div>`;
}

function renderRow(job) {
    const list = $('#dl-list');
    let row = document.getElementById(`job-${job.id}`);
    if (!row) {
        row = document.createElement('div');
        row.id = `job-${job.id}`;
        row.className = 'dl-row';
        row.setAttribute('role', 'option');
        row.dataset.id = job.id;
    }
    const html = rowHTML(job);
    if (row._html !== html) {
        row.innerHTML = html;
        row._html = html;
    }
    // Keep newest first: an entry that was re-queued moves to the top.
    const sorted = [...state.jobs.values()].sort((a, b) => b.createdAt - a.createdAt);
    const index = sorted.findIndex((j) => j.id === job.id);
    const next = sorted[index + 1] && document.getElementById(`job-${sorted[index + 1].id}`);
    if (row.parentNode !== list || (next && row.nextSibling !== next) || (!next && row !== list.lastElementChild)) {
        list.insertBefore(row, next || null);
    }
}

function renderList() {
    $('#dl-list').textContent = '';
    [...state.jobs.values()].sort((a, b) => b.createdAt - a.createdAt).forEach(renderRow);
    updateSummary();
}

function updateSummary() {
    const jobs = [...state.jobs.values()];
    const active = jobs.filter((j) => ACTIVE.has(j.status));
    $('#dl-empty').hidden = jobs.length > 0;
    $('#downloads-subtitle').textContent = active.length
        ? t('activeCount', { n: active.length })
        : jobs.length ? t('itemCount', { n: jobs.length }) : '';
    $('#clear-finished').disabled = jobs.length === active.length;

    const ring = $('#sidebar-progress');
    ring.hidden = !active.length;
    if (active.length) {
        const p = active.reduce((s, j) => s + (j.progress || 0), 0) / active.length;
        ring.innerHTML = `<svg viewBox="0 0 16 16" width="15" height="15"><circle class="track" cx="8" cy="8" r="6.3"/><circle class="bar" cx="8" cy="8" r="6.3" pathLength="100" stroke-dasharray="${Math.max(4, p * 100)} 100" transform="rotate(-90 8 8)"/></svg>`;
        ring.title = t('activeCount', { n: active.length });
    }
}

function onJob(job) {
    state.jobs.set(job.id, job);
    renderRow(job);
    updateSummary();
    guest('svu:state', { id: job.tweetId, state: guestState(job), progress: job.progress || 0 });
}

function select(id) {
    state.selected = id;
    $$('.dl-row').forEach((r) => r.classList.toggle('selected', r.dataset.id === id));
    const row = id && document.getElementById(`job-${id}`);
    if (row) row.scrollIntoView({ block: 'nearest' });
}

function runAction(act, job) {
    switch (act) {
        case 'cancel': api.invoke('jobs:cancel', job.id); break;
        case 'retry': api.invoke('jobs:retry', job.id); break;
        case 'reveal': if (job.files[0]) api.invoke('file:reveal', job.files[0]); break;
        case 'play': openViewer(job.id); break;
        case 'open': if (job.files[0]) api.invoke('file:open', job.files[0]); break;
        case 'remove': api.invoke('jobs:remove', job.id); break;
        case 'copy': api.invoke('clipboard:write', job.url).then(() => hud(t('copyLink'))); break;
        case 'post':
            switchView('browse');
            if (state.webview) state.webview.src = job.url;
            break;
        default: break;
    }
}

function jobMenu(job) {
    const done = job.status === 'done';
    const active = ACTIVE.has(job.status);
    return [
        { label: t(job.kind === 'photo' ? 'view' : 'play'), disabled: !done, run: () => runAction('play', job) },
        { label: t('openExternally'), disabled: !done, run: () => runAction('open', job) },
        { label: t('showInFolder'), disabled: !done, run: () => runAction('reveal', job) },
        'sep',
        { label: t('openPost'), run: () => runAction('post', job) },
        { label: t('copyLink'), run: () => runAction('copy', job) },
        'sep',
        active
            ? { label: t('cancel'), run: () => runAction('cancel', job) }
            : { label: done ? t('downloadAgain') : t('retry'), run: () => runAction('retry', job) },
        { label: t('remove'), run: () => runAction('remove', job) },
    ];
}

function setupList() {
    const list = $('#dl-list');
    const jobOf = (el) => state.jobs.get(el.closest('.dl-row')?.dataset.id);

    list.addEventListener('click', (e) => {
        const job = jobOf(e.target);
        if (!job) return select(null);
        const act = e.target.closest('[data-act]');
        if (act) runAction(act.dataset.act, job);
        else select(job.id);
    });
    list.addEventListener('dblclick', (e) => {
        const job = jobOf(e.target);
        if (job && !e.target.closest('[data-act]')) runAction(job.status === 'done' ? 'play' : 'post', job);
    });
    list.addEventListener('contextmenu', (e) => {
        const job = jobOf(e.target);
        if (!job) return;
        e.preventDefault();
        select(job.id);
        openMenu(jobMenu(job), { x: e.clientX, y: e.clientY });
    });
    // Broken thumbnails fall back to an icon.
    list.addEventListener('error', (e) => {
        if (e.target.tagName === 'IMG') e.target.replaceWith(document.createRange().createContextualFragment(Icons.svg('film')));
    }, true);

    $('#view-downloads').addEventListener('keydown', (e) => {
        if (e.target.tagName === 'INPUT') return;
        const rows = $$('.dl-row');
        const i = rows.findIndex((r) => r.dataset.id === state.selected);
        const job = state.jobs.get(state.selected);
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            const next = rows[Math.min(rows.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1)))];
            if (next) select(next.dataset.id);
        } else if ((e.key === 'Enter' || e.key === ' ') && job) {
            e.preventDefault();
            runAction(job.status === 'done' ? 'play' : 'post', job);
        } else if ((e.key === 'Delete' || e.key === 'Backspace') && job) {
            const neighbour = rows[i + 1] || rows[i - 1];
            runAction('remove', job);
            select(neighbour ? neighbour.dataset.id : null);
        }
    });

    $('#open-folder').addEventListener('click', () => api.invoke('folder:open'));
    $('#clear-finished').addEventListener('click', () => api.invoke('jobs:clear'));
}

// ---- viewer (in-app playback) -------------------------------------------------------------------

const VIDEO_FILE = /\.(mp4|m4v|mov|webm|mkv)$/i;
const viewer = { jobId: null, index: 0, idleTimer: null, scrubbing: false, frame: 0 };

const clock = (s) => {
    const t = Math.max(0, Math.floor(Number.isFinite(s) ? s : 0));
    const h = Math.floor(t / 3600);
    const m = Math.floor((t % 3600) / 60);
    const sec = String(t % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
};

const playable = (job) => job && job.status === 'done' && job.files.length > 0;
const viewerOpen = () => viewer.jobId !== null;
const currentFile = () => state.jobs.get(viewer.jobId)?.files[viewer.index];

function storedVolume() {
    try {
        const v = Number(localStorage.getItem('svu-volume'));
        return Number.isFinite(v) && localStorage.getItem('svu-volume') !== null ? v : 1;
    } catch { return 1; }
}

function openViewer(id, index = 0) {
    const job = state.jobs.get(id);
    if (!playable(job)) return;
    closeMenu();
    viewer.jobId = id;
    viewer.index = Math.min(index, job.files.length - 1);
    $('#viewer').hidden = false;
    select(id);
    showItem();
}

function showItem() {
    const job = state.jobs.get(viewer.jobId);
    const file = job.files[viewer.index];
    const video = $('#vw-video');
    const image = $('#vw-image');
    const stage = $('#vw-stage');
    const isVideo = VIDEO_FILE.test(file);
    const src = `svu-media://job/${job.id}/${viewer.index}?v=${job.finishedAt || 0}`;

    $('#vw-missing').hidden = true;
    stage.classList.toggle('photo', !isVideo);
    video.hidden = !isVideo;
    image.hidden = isVideo;
    if (isVideo) {
        image.removeAttribute('src');
        video.src = src;
        video.volume = storedVolume();
        video.play().catch(() => {});
    } else {
        stopVideo();
        image.src = src;
    }

    $('#vw-title').textContent = titleOf(job);
    $('#vw-sub').textContent = [handleOf(job), job.size ? fmt.bytes(job.size) : ''].filter(Boolean).join(' · ');
    const n = job.files.length;
    $('#vw-pager').hidden = n < 2;
    $('#vw-count').textContent = `${viewer.index + 1} / ${n}`;
    $('#vw-prev').disabled = viewer.index === 0;
    $('#vw-next').disabled = viewer.index === n - 1;
    syncControls();
    wake();
}

function stopVideo() {
    const video = $('#vw-video');
    video.pause();
    video.removeAttribute('src');
    video.load();
}

function closeViewer() {
    if (!viewerOpen()) return;
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    stopVideo();
    $('#vw-image').removeAttribute('src');
    $('#viewer').hidden = true;
    viewer.jobId = null;
    cancelAnimationFrame(viewer.frame);
    clearTimeout(viewer.idleTimer);
    if (state.view === 'downloads') $('#view-downloads').focus({ preventScroll: true });
}

/** Moves between the files of one post (multi-video posts, photo sets). */
function stepItem(delta) {
    const job = state.jobs.get(viewer.jobId);
    const next = viewer.index + delta;
    if (next < 0 || next >= job.files.length) return;
    viewer.index = next;
    showItem();
}

/** Moves to the previous / next finished download, like Quick Look in a Finder list. */
function stepJob(delta) {
    const list = [...state.jobs.values()].filter(playable).sort((a, b) => b.createdAt - a.createdAt);
    const next = list[list.findIndex((j) => j.id === viewer.jobId) + delta];
    if (next) openViewer(next.id);
}

function setFill(input, fraction) {
    input.style.setProperty('--fill', `${Math.max(0, Math.min(1, fraction)) * 100}%`);
}

function syncTime() {
    const video = $('#vw-video');
    const duration = video.duration || 0;
    $('#vw-elapsed').textContent = clock(video.currentTime);
    $('#vw-remaining').textContent = `−${clock(duration - video.currentTime)}`;
    if (!viewer.scrubbing) {
        const fraction = duration ? video.currentTime / duration : 0;
        $('#vw-scrub').value = Math.round(fraction * 1000);
        setFill($('#vw-scrub'), fraction);
    }
}

function syncControls() {
    const video = $('#vw-video');
    const playing = !video.paused && !video.ended;
    const play = $('#vw-play');
    play.innerHTML = Icons.svg(playing ? 'pauseFill' : 'playFill');
    play.title = t(playing ? 'pause' : 'play');

    const silent = video.muted || video.volume === 0;
    const mute = $('#vw-mute');
    mute.innerHTML = Icons.svg(silent ? 'speakerMute' : 'speaker');
    mute.title = t(silent ? 'unmute' : 'mute');
    const volume = $('#vw-volume');
    volume.value = Math.round((video.muted ? 0 : video.volume) * 100);
    setFill(volume, video.muted ? 0 : video.volume);

    const full = $('#vw-full');
    full.innerHTML = Icons.svg(document.fullscreenElement ? 'collapse' : 'expand');
    full.title = t(document.fullscreenElement ? 'exitFullScreen' : 'fullScreen');
    syncTime();
}

/** Shows the controls, then hides them (and the pointer) after a moment of stillness while playing. */
function wake() {
    const stage = $('#vw-stage');
    stage.classList.remove('idle');
    clearTimeout(viewer.idleTimer);
    const video = $('#vw-video');
    if (video.paused || stage.classList.contains('photo')) return;
    viewer.idleTimer = setTimeout(() => {
        if (!$('#vw-controls').matches(':hover') && !viewer.scrubbing) stage.classList.add('idle');
    }, 2500);
}

function togglePlay() {
    const video = $('#vw-video');
    if (video.paused || video.ended) video.play().catch(() => {});
    else video.pause();
}

function toggleFullScreen() {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else $('#vw-stage').requestFullscreen().catch(() => {});
}

function setupViewer() {
    const video = $('#vw-video');
    const stage = $('#vw-stage');

    const tick = () => {
        syncTime();
        if (!video.paused) viewer.frame = requestAnimationFrame(tick);
    };
    video.addEventListener('play', () => { syncControls(); tick(); wake(); });
    video.addEventListener('pause', () => { syncControls(); wake(); });
    video.addEventListener('ended', () => { syncControls(); wake(); });
    video.addEventListener('loadedmetadata', syncTime);
    video.addEventListener('volumechange', syncControls);
    video.addEventListener('error', () => { if (video.getAttribute('src')) $('#vw-missing').hidden = false; });
    $('#vw-image').addEventListener('error', (e) => { if (e.target.getAttribute('src')) $('#vw-missing').hidden = false; });

    video.addEventListener('click', togglePlay);
    video.addEventListener('dblclick', toggleFullScreen);
    stage.addEventListener('mousemove', wake);
    document.addEventListener('fullscreenchange', syncControls);

    $('#vw-play').addEventListener('click', togglePlay);
    $('#vw-full').addEventListener('click', toggleFullScreen);
    $('#vw-mute').addEventListener('click', () => {
        if (video.muted || video.volume === 0) {
            video.muted = false;
            if (video.volume === 0) video.volume = 0.5;
        } else {
            video.muted = true;
        }
    });

    const scrub = $('#vw-scrub');
    scrub.addEventListener('input', () => {
        viewer.scrubbing = true;
        const fraction = scrub.value / 1000;
        setFill(scrub, fraction);
        if (video.duration) video.currentTime = fraction * video.duration;
        syncTime();
    });
    scrub.addEventListener('change', () => { viewer.scrubbing = false; wake(); });

    const volume = $('#vw-volume');
    volume.addEventListener('input', () => {
        video.volume = volume.value / 100;
        video.muted = video.volume === 0;
        try { localStorage.setItem('svu-volume', String(video.volume)); } catch { /* not essential */ }
    });

    $('#vw-close').addEventListener('click', closeViewer);
    $('#vw-prev').addEventListener('click', () => stepItem(-1));
    $('#vw-next').addEventListener('click', () => stepItem(1));
    $('#vw-reveal').addEventListener('click', () => api.invoke('file:reveal', currentFile()));
    $('#vw-external').addEventListener('click', () => {
        video.pause();
        api.invoke('file:open', currentFile());
    });
    $('#viewer').addEventListener('mousedown', (e) => { if (e.target.id === 'viewer') closeViewer(); });

    // While the viewer is open it owns the keyboard.
    document.addEventListener('keydown', (e) => {
        const target = e.target instanceof Element ? e.target : document.body;
        if (!viewerOpen() || target.closest('input[type="text"]')) return;
        const isVideo = !$('#vw-stage').classList.contains('photo');
        const handlers = {
            Escape: () => (document.fullscreenElement ? document.exitFullscreen() : closeViewer()),
            ' ': () => (isVideo ? togglePlay() : closeViewer()),
            ArrowLeft: () => (isVideo ? (video.currentTime = Math.max(0, video.currentTime - 5)) : stepItem(-1)),
            ArrowRight: () => (isVideo ? (video.currentTime = Math.min(video.duration || 0, video.currentTime + 5)) : stepItem(1)),
            ArrowUp: () => stepJob(-1),
            ArrowDown: () => stepJob(1),
            f: toggleFullScreen,
            m: () => $('#vw-mute').click(),
        };
        const run = handlers[e.key];
        if (target.closest('.vw-range') && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) return;
        e.stopPropagation();
        if (run && !e.ctrlKey && !e.metaKey && !e.altKey) {
            e.preventDefault();
            run();
            wake();
        }
    }, true);
}

// ---- accounts -----------------------------------------------------------------------------------

function avatarHTML(account) {
    const initial = esc((account.displayName || account.username || '?').trim().charAt(0).toUpperCase());
    return account.avatarUrl
        ? `<img class="avatar" src="${esc(account.avatarUrl)}" alt="" draggable="false" data-initial="${initial}">`
        : `<span class="avatar">${initial}</span>`;
}

function renderAccounts() {
    const { accounts, activePartition } = state.accounts;
    const list = $('#account-list');
    const signedIn = accounts.some((a) => a.partition === activePartition);
    list.innerHTML = accounts.map((a) => `
        <button class="sl-item" data-account="${esc(a.id)}" title="@${esc(a.username)}">
            ${avatarHTML(a)}
            <span class="sl-label">${esc(a.displayName || a.username)}</span>
            ${a.partition === activePartition ? `<span class="sl-check">${Icons.svg('checkmark') || ''}</span>` : ''}
        </button>`).join('') + (signedIn ? '' : `
        <button class="sl-item muted" data-sign-in>
            <span class="sl-icon">${Icons.svg('person')}</span>
            <span class="sl-label">${esc(accounts.length ? t('signingIn') : t('notSignedIn'))}</span>
        </button>`);
}

function setupAccounts() {
    const list = $('#account-list');
    list.addEventListener('click', (e) => {
        const row = e.target.closest('.sl-item');
        if (!row) return;
        if (row.dataset.signIn !== undefined) {
            switchView('browse');
            if (state.webview) state.webview.src = X_LOGIN;
        } else {
            api.invoke('accounts:switch', row.dataset.account);
            switchView('browse');
        }
    });
    list.addEventListener('contextmenu', (e) => {
        const row = e.target.closest('[data-account]');
        if (!row) return;
        e.preventDefault();
        const id = row.dataset.account;
        const active = state.accounts.accounts.find((a) => a.id === id)?.partition === state.accounts.activePartition;
        openMenu([
            { label: t('use'), disabled: active, run: () => api.invoke('accounts:switch', id) },
            'sep',
            { label: t('removeAccount'), destructive: true, run: () => api.invoke('accounts:remove', id) },
        ], { x: e.clientX, y: e.clientY });
    });
    list.addEventListener('error', (e) => {
        const img = e.target;
        if (img.tagName !== 'IMG') return;
        const span = document.createElement('span');
        span.className = 'avatar';
        span.textContent = img.dataset.initial || '?';
        img.replaceWith(span);
    }, true);
    $('#add-account').addEventListener('click', () => api.invoke('accounts:new'));
}

function onAccounts(snapshot) {
    state.accounts = snapshot;
    renderAccounts();
    if (snapshot.activePartition !== state.partition) mountWebview(snapshot.activePartition);
}

// ---- bulk -----------------------------------------------------------------------------------------

function openBulkMenu() {
    state.bulkVisible = [];
    guest('svu:bulk-scan');
    const button = $('#bulk-button');
    const r = button.getBoundingClientRect();
    openMenu([
        { id: 'visible', label: t('bulkVisible'), sub: t('bulkVisibleNone'), disabled: true, run: () => {
            enqueue(state.bulkVisible.map((url) => ({ url })), { source: 'bulk' });
        } },
        { label: t('bulkScroll'), sub: t('bulkScrollHint'), run: startBulk },
    ], { x: r.right, y: r.bottom + 6, alignEnd: true });
}

function showVisibleCount(urls) {
    state.bulkVisible = urls;
    const item = $('#menu [data-id="visible"]');
    if (!item) return;
    item.disabled = !urls.length;
    item.querySelector('small').textContent = urls.length ? t('bulkVisibleCount', { n: urls.length }) : t('bulkVisibleNone');
}

function startBulk() {
    state.bulk = { found: 0, queued: 0 };
    $('#bulk-count').textContent = t('bulkFound', { n: 0 });
    guest('svu:bulk-start');
    updateToolbar();
}

async function bulkFound(urls) {
    if (!state.bulk) return;
    state.bulk.found += urls.length;
    $('#bulk-count').textContent = t('bulkFound', { n: state.bulk.found });
    const results = await api.invoke('jobs:enqueue', urls.map((url) => ({ url })), {});
    if (state.bulk) state.bulk.queued += results.filter((r) => r.status === 'queued').length;
}

function stopBulk() {
    guest('svu:bulk-stop');
    bulkDone();
}

function bulkDone() {
    if (!state.bulk) return;
    const { queued } = state.bulk;
    state.bulk = null;
    updateToolbar();
    if (queued) hud(queued === 1 ? t('added') : t('addedMany', { n: queued }), [{ label: t('show'), run: () => switchView('downloads') }]);
}

// ---- menu -----------------------------------------------------------------------------------------

let menuCleanup = null;
function closeMenu() {
    if (menuCleanup) menuCleanup();
}

function openMenu(items, { x, y, alignEnd = false }) {
    closeMenu();
    const menu = $('#menu');
    menu.innerHTML = items.map((item, i) => (item === 'sep'
        ? '<div class="menu-sep"></div>'
        : `<button class="menu-item${item.sub ? ' tall' : ''}${item.destructive ? ' destructive' : ''}" data-i="${i}"${item.id ? ` data-id="${item.id}"` : ''}${item.disabled ? ' disabled' : ''}>
               <span>${esc(item.label)}</span>${item.sub ? `<small>${esc(item.sub)}</small>` : ''}
           </button>`)).join('');
    menu.hidden = false;

    const { innerWidth: W, innerHeight: H } = window;
    const w = menu.offsetWidth;
    const h = menu.offsetHeight;
    const left = alignEnd ? x - w : x;
    menu.style.left = `${Math.max(6, Math.min(left, W - w - 6))}px`;
    menu.style.top = `${Math.max(6, y + h > H - 6 ? y - h : y)}px`;

    const onClick = (e) => {
        const b = e.target.closest('.menu-item');
        if (!b || b.disabled) return;
        const item = items[b.dataset.i];
        closeMenu();
        item.run();
    };
    const onOutside = (e) => { if (!menu.contains(e.target)) closeMenu(); };
    const onKey = (e) => {
        const buttons = $$('.menu-item:not(:disabled)', menu);
        const current = buttons.indexOf($('.menu-item.focused', menu));
        if (e.key === 'Escape') closeMenu();
        else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            const next = buttons[(current + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length];
            buttons.forEach((b) => b.classList.toggle('focused', b === next));
        } else if (e.key === 'Enter' && current >= 0) {
            e.preventDefault();
            buttons[current].click();
        }
    };
    menu.addEventListener('click', onClick);
    setTimeout(() => document.addEventListener('mousedown', onOutside, true));
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', closeMenu);
    menuCleanup = () => {
        menu.hidden = true;
        menu.removeEventListener('click', onClick);
        document.removeEventListener('mousedown', onOutside, true);
        document.removeEventListener('keydown', onKey, true);
        window.removeEventListener('blur', closeMenu);
        menuCleanup = null;
    };
}

// ---- HUD ------------------------------------------------------------------------------------------

let hudTimer = null;
function hud(text, actions = []) {
    const el = $('#hud');
    el.innerHTML = `<span class="hud-text">${esc(text)}</span>${actions.map((a, i) => `<button class="hud-action" data-i="${i}">${esc(a.label)}</button>`).join('')}`;
    el.onclick = (e) => {
        const b = e.target.closest('.hud-action');
        if (!b) return;
        el.classList.remove('visible');
        actions[b.dataset.i].run();
    };
    el.classList.add('visible');
    clearTimeout(hudTimer);
    const hide = () => { hudTimer = setTimeout(() => el.classList.remove('visible'), actions.length ? 5000 : 2200); };
    el.onmouseenter = () => clearTimeout(hudTimer);
    el.onmouseleave = hide;
    hide();
}

// ---- engine ---------------------------------------------------------------------------------------

function renderEngine() {
    const s = state.engine.state;
    const banner = $('#engine-banner');
    banner.hidden = s !== 'installing' && s !== 'missing';
    $('#engine-spinner').hidden = s !== 'installing';
    $('#engine-warning').hidden = s !== 'missing';
    $('#engine-retry').hidden = s !== 'missing';
    $('#engine-text').textContent = s === 'missing' ? t('engineSetupFailed') : t('engineSetup');
}

// ---- boot -----------------------------------------------------------------------------------------

function onCommand({ name, arg }) {
    const wv = state.webview;
    switch (name) {
        case 'focus-link': $('#link-input').focus(); $('#link-input').select(); break;
        case 'download-clipboard': enqueueText(arg); break;
        case 'view': switchView(arg); break;
        case 'play':
            switchView('downloads');
            openViewer(arg);
            break;
        case 'back': if (wv?.canGoBack()) wv.goBack(); break;
        case 'forward': if (wv?.canGoForward()) wv.goForward(); break;
        case 'reload': if (state.view === 'browse' && wv) wv.reload(); break;
        case 'sign-in':
            switchView('browse');
            if (wv) wv.src = X_LOGIN;
            break;
        default: break;
    }
}

function refreshStrings() {
    applyStrings();
    renderAccounts();
    renderList();
    renderEngine();
    sendGuestConfig();
}

/** The launch password screen. Nothing else is built until it succeeds. */
function showLock() {
    return new Promise((resolve) => {
        const lock = $('#lock');
        const form = $('#lock-form');
        const field = $('#lock-field');
        const input = $('#lock-input');
        const go = $('#lock-go');
        const message = $('#lock-message');
        document.body.classList.add('locked');
        lock.hidden = false;
        buildTrafficLights($('#lock-lights'));
        applyStrings(lock);
        input.focus();

        let waitTimer = null;
        const say = (text, error) => {
            message.textContent = text;
            message.classList.toggle('error', !!error);
        };
        const countdown = (seconds) => {
            input.disabled = true;
            go.hidden = true;
            let left = seconds;
            say(t('lockWait', { s: left }), true);
            clearInterval(waitTimer);
            waitTimer = setInterval(() => {
                left--;
                if (left > 0) return say(t('lockWait', { s: left }), true);
                clearInterval(waitTimer);
                input.disabled = false;
                say('');
                input.focus();
            }, 1000);
        };

        input.addEventListener('input', () => {
            go.hidden = !input.value;
            say('');
        });
        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            if (!input.value || input.disabled) return;
            const result = await api.invoke('lock:unlock', input.value);
            if (result.ok) {
                clearInterval(waitTimer);
                lock.hidden = true;
                document.body.classList.remove('locked');
                resolve();
                return;
            }
            input.value = '';
            go.hidden = true;
            field.classList.remove('shake');
            void field.offsetWidth;
            field.classList.add('shake');
            if (result.wait) countdown(result.wait);
            else say(t('lockWrong'), true);
        });
    });
}

async function boot() {
    let data = await api.invoke('app:bootstrap');
    document.body.classList.add(`platform-${data.platform}`);
    setLanguage(data.lang);
    if (data.locked) {
        await showLock();
        data = await api.invoke('app:bootstrap');
    }
    state.settings = data.settings;
    state.accounts = data.accounts;
    state.engine = data.engine;
    data.jobs.forEach((j) => state.jobs.set(j.id, j));

    buildTrafficLights($('#traffic-lights'));
    fillIcons();
    applyStrings();
    setupLinkField();
    setupList();
    setupViewer();
    setupAccounts();

    $$('.sidebar [data-view]').forEach((b) => b.addEventListener('click', () => switchView(b.dataset.view)));
    $('#open-settings').addEventListener('click', () => api.invoke('settings:open'));
    $('#nav-back').addEventListener('click', () => onCommand({ name: 'back' }));
    $('#nav-forward').addEventListener('click', () => onCommand({ name: 'forward' }));
    $('#nav-reload').addEventListener('click', () => state.webview?.reload());
    $('#post-download').addEventListener('click', () => enqueue([{ url: state.url }], { source: 'toolbar' }));
    $('#bulk-button').addEventListener('click', openBulkMenu);
    $('#bulk-stop').addEventListener('click', stopBulk);
    $('#engine-retry').addEventListener('click', () => api.invoke('engine:update'));

    // Paste or drop a post link anywhere outside the X page to download it.
    document.addEventListener('paste', (e) => {
        if (e.target.closest('input, textarea')) return;
        enqueueText(e.clipboardData.getData('text'));
    });
    document.addEventListener('dragover', (e) => e.preventDefault());
    document.addEventListener('drop', (e) => {
        e.preventDefault();
        enqueueText(e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain'));
    });

    api.on('window:state', ({ focused }) => document.body.classList.toggle('window-inactive', !focused));
    api.on('jobs:job', onJob);
    api.on('jobs:removed', (id) => {
        if (viewer.jobId === id) closeViewer();
        state.jobs.delete(id);
        document.getElementById(`job-${id}`)?.remove();
        if (state.selected === id) state.selected = null;
        updateSummary();
        sendGuestConfig();
    });
    api.on('jobs:reset', (list) => {
        state.jobs = new Map(list.map((j) => [j.id, j]));
        renderList();
        sendGuestConfig();
    });
    api.on('accounts:changed', onAccounts);
    api.on('engine:status', (s) => { state.engine = s; renderEngine(); });
    api.on('settings:changed', ({ settings, lang }) => {
        state.settings = settings;
        if (lang !== state.lang) {
            setLanguage(lang);
            refreshStrings();
        }
    });
    api.on('clipboard:offer', showSuggestion);
    api.on('enqueue:result', (results) => reportResults(results, [], 'menu'));
    api.on('menu:command', onCommand);

    renderAccounts();
    renderList();
    renderEngine();
    mountWebview(state.accounts.activePartition);
    switchView('browse');
}

boot();
