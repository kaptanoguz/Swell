'use strict';

const api = window.swell;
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
const fmtCache = new Map();

// ---- strings & icons ------------------------------------------------------

function setLanguage(lang) {
    state.lang = lang;
    state.t = I18N.translator(lang);
    fmtCache.clear();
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
        const key = `u:${state.lang}:${unit}:${digits}`;
        let nf = fmtCache.get(key);
        if (!nf) {
            nf = new Intl.NumberFormat(state.lang, { style: 'unit', unit, unitDisplay: 'short', maximumFractionDigits: digits });
            fmtCache.set(key, nf);
        }
        return nf.format(value);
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
        const now = new Date();
        const today = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
        const key = `d:${state.lang}:${today ? 't' : 'd'}`;
        let df = fmtCache.get(key);
        if (!df) {
            df = new Intl.DateTimeFormat(state.lang, today ? { timeStyle: 'short' } : { dateStyle: 'medium' });
            fmtCache.set(key, df);
        }
        return df.format(d);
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
    guest('swell:config', {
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
        if (post) guest('swell:state', { id: post.id, state: 'done', progress: 1 });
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

function createRow(job) {
    const row = document.createElement('div');
    row.id = `job-${job.id}`;
    row.className = 'dl-row';
    row.setAttribute('role', 'option');
    row.dataset.id = job.id;

    const thumb = document.createElement('div');
    thumb.className = 'dl-thumb';

    const body = document.createElement('div');
    body.className = 'dl-body';

    const title = document.createElement('div');
    title.className = 'dl-title';

    const bar = document.createElement('div');
    bar.className = 'dl-bar';
    bar.hidden = true;
    const barFill = document.createElement('span');
    bar.appendChild(barFill);

    const meta = document.createElement('div');
    meta.className = 'dl-meta num';

    body.append(title, bar, meta);

    const actions = document.createElement('div');
    actions.className = 'dl-actions';

    row.append(thumb, body, actions);
    row._els = { thumb, title, bar, barFill, meta, actions };
    return row;
}

function renderRow(job, mount = true) {
    const list = $('#dl-list');
    let row = document.getElementById(`job-${job.id}`);
    if (!row) row = createRow(job);
    const els = row._els;

    const countNum = job.status === 'done' && job.files.length > 1 ? job.files.length : 0;
    const thumbKey = `${job.thumbnail || ''}|${job.kind || ''}|${countNum}`;
    if (row._thumbKey !== thumbKey) {
        row._thumbKey = thumbKey;
        const thumb = job.thumbnail
            ? `<img src="${esc(job.thumbnail)}" alt="" loading="lazy" draggable="false">`
            : Icons.svg(job.kind === 'photo' ? 'photo' : 'film');
        const count = countNum ? `<span class="dl-count num">${countNum}</span>` : '';
        els.thumb.innerHTML = thumb + count;
    }

    const playTitleKey = job.status === 'done' && job.files.length ? (job.kind === 'photo' ? 'view' : 'play') : '';
    const playKey = `${playTitleKey}|${state.lang}`;
    if (row._playKey !== playKey) {
        row._playKey = playKey;
        if (playTitleKey) {
            els.thumb.dataset.act = 'play';
            els.thumb.title = t(playTitleKey);
        } else {
            delete els.thumb.dataset.act;
            els.thumb.removeAttribute('title');
        }
    }

    const titleText = titleOf(job);
    if (row._title !== titleText) {
        row._title = titleText;
        els.title.textContent = titleText;
    }

    const active = ACTIVE.has(job.status);
    els.bar.hidden = !active;
    if (active) {
        const det = job.status === 'downloading' && job.progress;
        els.bar.classList.toggle('indeterminate', !det);
        const width = det ? `${Math.round(job.progress * 1000) / 10}%` : '30%';
        if (row._barWidth !== width) {
            row._barWidth = width;
            els.barFill.style.width = width;
        }
    } else {
        row._barWidth = null;
    }

    const metaText = metaOf(job);
    if (row._metaText !== metaText) {
        row._metaText = metaText;
        els.meta.textContent = metaText;
    }
    const isErr = job.status === 'failed';
    if (row._isErr !== isErr) {
        row._isErr = isErr;
        els.meta.classList.toggle('error', isErr);
    }
    const metaTitle = isErr && job.errorDetail ? job.errorDetail : '';
    if (row._metaTitle !== metaTitle) {
        row._metaTitle = metaTitle;
        if (metaTitle) els.meta.title = metaTitle;
        else els.meta.removeAttribute('title');
    }

    const actType = active ? 'cancel' : job.status === 'done' ? 'reveal' : 'retry';
    const actKey = `${actType}|${state.lang}`;
    if (row._actKey !== actKey) {
        row._actKey = actKey;
        const icon = actType === 'cancel' ? 'xmark' : actType === 'reveal' ? 'magnifier' : 'retry';
        const titleKey = actType === 'cancel' ? 'cancel' : actType === 'reveal' ? 'showInFolder' : 'retry';
        els.actions.innerHTML = `<button class="dl-act" data-act="${actType}" title="${esc(t(titleKey))}">${Icons.svg(icon)}</button>`;
    }

    row.classList.toggle('selected', job.id === state.selected);

    const createdAt = Number(job.createdAt) || 0;
    if (mount) {
        if (row.parentNode !== list || Number(row.dataset.createdAt) !== createdAt) {
            row.dataset.createdAt = String(createdAt);
            let before = null;
            for (const child of list.children) {
                if (child !== row && Number(child.dataset.createdAt) <= createdAt) {
                    before = child;
                    break;
                }
            }
            list.insertBefore(row, before);
        }
    } else {
        row.dataset.createdAt = String(createdAt);
    }
    return row;
}

function renderList() {
    const list = $('#dl-list');
    const sorted = [...state.jobs.values()].sort((a, b) => b.createdAt - a.createdAt);
    const frag = document.createDocumentFragment();
    for (const job of sorted) frag.appendChild(renderRow(job, false));
    list.replaceChildren(frag);
    updateSummary();
}

function updateSummary() {
    let total = 0;
    let activeCount = 0;
    let progressSum = 0;
    for (const j of state.jobs.values()) {
        total++;
        if (ACTIVE.has(j.status)) {
            activeCount++;
            progressSum += j.progress || 0;
        }
    }
    $('#dl-empty').hidden = total > 0;
    $('#downloads-subtitle').textContent = activeCount
        ? t('activeCount', { n: activeCount })
        : total ? t('itemCount', { n: total }) : '';
    $('#clear-finished').disabled = total === activeCount;

    const ring = $('#sidebar-progress');
    ring.hidden = !activeCount;
    if (activeCount) {
        const p = progressSum / activeCount;
        const dash = `${Math.max(4, p * 100)} 100`;
        const bar = ring.querySelector('.bar');
        if (!bar) {
            ring.innerHTML = `<svg viewBox="0 0 16 16" width="15" height="15"><circle class="track" cx="8" cy="8" r="6.3"/><circle class="bar" cx="8" cy="8" r="6.3" pathLength="100" stroke-dasharray="${dash}" transform="rotate(-90 8 8)"/></svg>`;
        } else {
            bar.setAttribute('stroke-dasharray', dash);
        }
        ring.title = t('activeCount', { n: activeCount });
    }
}

function onJob(job) {
    state.jobs.set(job.id, job);
    renderRow(job);
    updateSummary();
    guest('swell:state', { id: job.tweetId, state: guestState(job), progress: job.progress || 0 });
}

function select(id) {
    if (state.selected && state.selected !== id) {
        document.getElementById(`job-${state.selected}`)?.classList.remove('selected');
    }
    state.selected = id;
    const row = id && document.getElementById(`job-${id}`);
    if (row) {
        row.classList.add('selected');
        row.scrollIntoView({ block: 'nearest' });
    }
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
const viewer = { jobId: null, index: 0, idleTimer: null, scrubbing: false, frame: 0, els: null, lastElapsed: '', lastRemaining: '', lastScrub: -1 };
const vw = () => viewer.els || (viewer.els = {
    root: $('#viewer'), stage: $('#vw-stage'), video: $('#vw-video'), image: $('#vw-image'),
    missing: $('#vw-missing'), controls: $('#vw-controls'), title: $('#vw-title'), sub: $('#vw-sub'),
    pager: $('#vw-pager'), count: $('#vw-count'), prev: $('#vw-prev'), next: $('#vw-next'),
    elapsed: $('#vw-elapsed'), remaining: $('#vw-remaining'), scrub: $('#vw-scrub'),
    play: $('#vw-play'), mute: $('#vw-mute'), volume: $('#vw-volume'), full: $('#vw-full'),
});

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
        const raw = localStorage.getItem('swell-volume') ?? localStorage.getItem('svu-volume');
        if (raw === null) return 1;
        const v = Number(raw);
        return Number.isFinite(v) ? v : 1;
    } catch { return 1; }
}

function openViewer(id, index = 0) {
    const job = state.jobs.get(id);
    if (!playable(job)) return;
    closeMenu();
    viewer.jobId = id;
    viewer.index = Math.min(index, job.files.length - 1);
    vw().root.hidden = false;
    select(id);
    showItem();
}

function showItem() {
    const job = state.jobs.get(viewer.jobId);
    const file = job.files[viewer.index];
    const { video, image, stage, missing, title, sub, pager, count, prev, next } = vw();
    const isVideo = VIDEO_FILE.test(file);
    const src = `swell-media://job/${job.id}/${viewer.index}?v=${job.finishedAt || 0}`;

    missing.hidden = true;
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

    title.textContent = titleOf(job);
    sub.textContent = [handleOf(job), job.size ? fmt.bytes(job.size) : ''].filter(Boolean).join(' · ');
    const n = job.files.length;
    pager.hidden = n < 2;
    count.textContent = `${viewer.index + 1} / ${n}`;
    prev.disabled = viewer.index === 0;
    next.disabled = viewer.index === n - 1;
    viewer.lastElapsed = '';
    viewer.lastRemaining = '';
    viewer.lastScrub = -1;
    syncControls();
    wake();
}

function stopVideo() {
    const { video } = vw();
    video.pause();
    video.removeAttribute('src');
    video.load();
}

function closeViewer() {
    if (!viewerOpen()) return;
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    stopVideo();
    const { image, root } = vw();
    image.removeAttribute('src');
    root.hidden = true;
    viewer.jobId = null;
    if (viewer.frame) {
        cancelAnimationFrame(viewer.frame);
        viewer.frame = 0;
    }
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
    const { video, elapsed, remaining, scrub } = vw();
    const duration = video.duration || 0;
    const eStr = clock(video.currentTime);
    if (viewer.lastElapsed !== eStr) {
        viewer.lastElapsed = eStr;
        elapsed.textContent = eStr;
    }
    const rStr = `−${clock(duration - video.currentTime)}`;
    if (viewer.lastRemaining !== rStr) {
        viewer.lastRemaining = rStr;
        remaining.textContent = rStr;
    }
    if (!viewer.scrubbing) {
        const fraction = duration ? video.currentTime / duration : 0;
        const val = Math.round(fraction * 1000);
        if (viewer.lastScrub !== val) {
            viewer.lastScrub = val;
            scrub.value = val;
            setFill(scrub, fraction);
        }
    }
}

function syncControls() {
    const { video, play, mute, volume, full } = vw();
    const playing = !video.paused && !video.ended;
    play.innerHTML = Icons.svg(playing ? 'pauseFill' : 'playFill');
    play.title = t(playing ? 'pause' : 'play');

    const silent = video.muted || video.volume === 0;
    mute.innerHTML = Icons.svg(silent ? 'speakerMute' : 'speaker');
    mute.title = t(silent ? 'unmute' : 'mute');
    volume.value = Math.round((video.muted ? 0 : video.volume) * 100);
    setFill(volume, video.muted ? 0 : video.volume);

    full.innerHTML = Icons.svg(document.fullscreenElement ? 'collapse' : 'expand');
    full.title = t(document.fullscreenElement ? 'exitFullScreen' : 'fullScreen');
    syncTime();
}

/** Shows the controls, then hides them (and the pointer) after a moment of stillness while playing. */
function wake() {
    const { stage, video, controls } = vw();
    stage.classList.remove('idle');
    clearTimeout(viewer.idleTimer);
    if (video.paused || stage.classList.contains('photo')) return;
    viewer.idleTimer = setTimeout(() => {
        if (!controls.matches(':hover') && !viewer.scrubbing) stage.classList.add('idle');
    }, 2500);
}

function togglePlay() {
    const { video } = vw();
    if (video.paused || video.ended) video.play().catch(() => {});
    else video.pause();
}

function toggleFullScreen() {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else vw().stage.requestFullscreen().catch(() => {});
}

function setupViewer() {
    const { root, video, image, stage, missing, play, full, mute, scrub, volume } = vw();

    const cancelTick = () => {
        if (viewer.frame) {
            cancelAnimationFrame(viewer.frame);
            viewer.frame = 0;
        }
    };
    const tick = () => {
        syncTime();
        viewer.frame = !video.paused && !video.ended ? requestAnimationFrame(tick) : 0;
    };
    video.addEventListener('play', () => { syncControls(); cancelTick(); tick(); wake(); });
    video.addEventListener('pause', () => { cancelTick(); syncControls(); wake(); });
    video.addEventListener('ended', () => { cancelTick(); syncControls(); wake(); });
    video.addEventListener('loadedmetadata', syncTime);
    video.addEventListener('volumechange', syncControls);
    video.addEventListener('error', () => { if (video.getAttribute('src')) missing.hidden = false; });
    image.addEventListener('error', (e) => { if (e.target.getAttribute('src')) missing.hidden = false; });

    video.addEventListener('click', togglePlay);
    video.addEventListener('dblclick', toggleFullScreen);
    stage.addEventListener('mousemove', wake);
    document.addEventListener('fullscreenchange', syncControls);

    play.addEventListener('click', togglePlay);
    full.addEventListener('click', toggleFullScreen);
    mute.addEventListener('click', () => {
        if (video.muted || video.volume === 0) {
            video.muted = false;
            if (video.volume === 0) video.volume = 0.5;
        } else {
            video.muted = true;
        }
    });

    scrub.addEventListener('input', () => {
        viewer.scrubbing = true;
        const fraction = scrub.value / 1000;
        viewer.lastScrub = Number(scrub.value);
        setFill(scrub, fraction);
        if (video.duration) video.currentTime = fraction * video.duration;
        syncTime();
    });
    scrub.addEventListener('change', () => { viewer.scrubbing = false; wake(); });

    volume.addEventListener('input', () => {
        video.volume = volume.value / 100;
        video.muted = video.volume === 0;
        try { localStorage.setItem('swell-volume', String(video.volume)); } catch { /* not essential */ }
    });

    $('#vw-close').addEventListener('click', closeViewer);
    $('#vw-prev').addEventListener('click', () => stepItem(-1));
    $('#vw-next').addEventListener('click', () => stepItem(1));
    $('#vw-reveal').addEventListener('click', () => api.invoke('file:reveal', currentFile()));
    $('#vw-external').addEventListener('click', () => {
        video.pause();
        api.invoke('file:open', currentFile());
    });
    root.addEventListener('mousedown', (e) => { if (e.target.id === 'viewer') closeViewer(); });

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
    guest('swell:bulk-scan');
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
    guest('swell:bulk-start');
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
    guest('swell:bulk-stop');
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
        if (viewer.jobId && !state.jobs.has(viewer.jobId)) closeViewer();
        if (state.selected && !state.jobs.has(state.selected)) state.selected = null;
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
