'use strict';

const api = window.swell;
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let t = (k) => k;
let lang = 'en';
let settings = {};
let accounts = { accounts: [], activePartition: null };
let engine = {};
let tab = new URLSearchParams(location.search).get('tab') || 'general';
let selectedAccount = null;

function applyStrings() {
    $$('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
    $$('[data-i18n-title]').forEach((el) => {
        el.title = t(el.dataset.i18nTitle);
        el.setAttribute('aria-label', el.title);
    });
    $$('[data-i18n-placeholder]').forEach((el) => { el.placeholder = t(el.dataset.i18nPlaceholder); });
    const language = $('#language');
    language.innerHTML = `<option value="system">${esc(t('themeSystem'))}</option>`
        + I18N.languages.map((l) => `<option value="${l.code}">${esc(l.name)}</option>`).join('');
    language.value = settings.language || 'system';
    showTab(tab);
}

function setLanguage(code) {
    lang = code;
    t = I18N.translator(code);
    document.documentElement.lang = code;
    document.documentElement.dir = I18N.isRTL(code) ? 'rtl' : 'ltr';
}

function showTab(name) {
    tab = name;
    $$('.tab').forEach((b) => b.classList.toggle('selected', b.dataset.tab === name));
    $$('.page').forEach((p) => p.classList.toggle('active', p.dataset.page === name));
    const title = t({ general: 'general', accounts: 'accounts', about: 'about' }[name]);
    $('#window-title').textContent = title;
    document.title = title;
}

// ---- General ----------------------------------------------------------------------

function renderSettings() {
    const dir = settings.downloadDir || '';
    $('#download-dir-name').textContent = dir.split(/[\\/]/).filter(Boolean).pop() || dir;
    $('#download-dir').title = dir;
    for (const id of ['quality', 'concurrent', 'theme', 'language']) $(`#${id}`).value = String(settings[id]);
    for (const id of ['skipDuplicates', 'clipboard', 'notify']) $(`#${id}`).checked = !!settings[id];
    $('#lockEnabled').checked = !!settings.lockEnabled;
    $('#password-row').hidden = !settings.lockEnabled;
}

// ---- Privacy (launch password) ---------------------------------------------------------

const SHEETS = {
    set: { title: 'setPasswordTitle', text: 'setPasswordText', ok: 'save', fields: ['pw-new', 'pw-confirm'] },
    change: { title: 'changePasswordTitle', text: '', ok: 'save', fields: ['pw-current', 'pw-new', 'pw-confirm'] },
    off: { title: 'removePasswordTitle', text: 'removePasswordText', ok: 'turnOff', fields: ['pw-current'] },
};
let sheetMode = null;

function openSheet(mode) {
    sheetMode = mode;
    const spec = SHEETS[mode];
    $('#sheet-title').textContent = t(spec.title);
    $('#sheet-text').textContent = spec.text ? t(spec.text) : '';
    $('#sheet-text').hidden = !spec.text;
    $('#sheet-ok').textContent = t(spec.ok);
    $('#sheet-error').textContent = '';
    for (const id of ['pw-current', 'pw-new', 'pw-confirm']) {
        $(`#${id}`).value = '';
        $(`#${id}`).hidden = !spec.fields.includes(id);
    }
    $('#sheet').hidden = false;
    $(`#${spec.fields[0]}`).focus();
}

function closeSheet() {
    sheetMode = null;
    $('#sheet').hidden = true;
    renderSettings(); // puts the switch back if the sheet was cancelled
}

function setupPrivacy() {
    $('#lockEnabled').addEventListener('change', (e) => openSheet(e.target.checked ? 'set' : 'off'));
    $('#change-password').addEventListener('click', () => openSheet('change'));
    $('#sheet-cancel').addEventListener('click', closeSheet);
    $('#sheet-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const current = $('#pw-current').value;
        const next = $('#pw-new').value;
        const error = (key) => { $('#sheet-error').textContent = t(key); };
        if (sheetMode !== 'off') {
            if (next.length < 4) return error('tooShort');
            if (next !== $('#pw-confirm').value) return error('mismatch');
        }
        const result = await api.invoke('lock:set', { current, next: sheetMode === 'off' ? null : next });
        if (result.ok) closeSheet();
        else error(result.error === 'short' ? 'tooShort' : 'lockWrong');
    });
}

function setupGeneral() {
    $('#choose-dir').addEventListener('click', () => api.invoke('settings:choose-folder'));
    $('#download-dir').addEventListener('click', () => api.invoke('folder:open'));
    for (const id of ['quality', 'theme', 'language']) {
        $(`#${id}`).addEventListener('change', (e) => api.invoke('settings:set', { [id]: e.target.value }));
    }
    $('#concurrent').addEventListener('change', (e) => api.invoke('settings:set', { concurrent: Number(e.target.value) }));
    for (const id of ['skipDuplicates', 'clipboard', 'notify']) {
        $(`#${id}`).addEventListener('change', (e) => api.invoke('settings:set', { [id]: e.target.checked }));
    }
}

// ---- Accounts ----------------------------------------------------------------------

function renderAccounts() {
    const list = $('#account-list');
    if (!accounts.accounts.some((a) => a.id === selectedAccount)) selectedAccount = null;
    if (!accounts.accounts.length) {
        list.innerHTML = `<div class="account-empty">${esc(t('noAccounts'))}</div>`;
    } else {
        list.innerHTML = accounts.accounts.map((a) => {
            const initial = esc((a.displayName || a.username).charAt(0).toUpperCase());
            const avatar = a.avatarUrl
                ? `<img class="avatar" src="${esc(a.avatarUrl)}" alt="" draggable="false" data-initial="${initial}">`
                : `<span class="avatar">${initial}</span>`;
            const active = a.partition === accounts.activePartition
                ? `<span class="account-active">${Icons.svg('checkmark')}${esc(t('active'))}</span>`
                : '';
            return `<button class="account${a.id === selectedAccount ? ' selected' : ''}" data-id="${esc(a.id)}" role="option">
                ${avatar}
                <span class="account-text"><span class="account-name">${esc(a.displayName || a.username)}</span><span class="account-handle">@${esc(a.username)}</span></span>
                ${active}
            </button>`;
        }).join('');
    }
    $('#account-remove').disabled = !selectedAccount;
}

function setupAccounts() {
    const list = $('#account-list');
    list.addEventListener('click', (e) => {
        const row = e.target.closest('.account');
        selectedAccount = row ? row.dataset.id : null;
        renderAccounts();
    });
    list.addEventListener('dblclick', (e) => {
        const row = e.target.closest('.account');
        if (row) api.invoke('accounts:switch', row.dataset.id);
    });
    list.addEventListener('keydown', (e) => {
        if ((e.key === 'Delete' || e.key === 'Backspace') && selectedAccount) api.invoke('accounts:remove', selectedAccount);
    });
    list.addEventListener('error', (e) => {
        const img = e.target;
        if (img.tagName !== 'IMG') return;
        const span = document.createElement('span');
        span.className = 'avatar';
        span.textContent = img.dataset.initial || '?';
        img.replaceWith(span);
    }, true);
    $('#account-add').addEventListener('click', () => api.invoke('accounts:new'));
    $('#account-remove').addEventListener('click', () => {
        if (selectedAccount) api.invoke('accounts:remove', selectedAccount);
    });

    $('#import').addEventListener('click', async () => {
        const select = $('#import-browser');
        const browser = select.options[select.selectedIndex].text;
        const status = $('#import-status');
        const button = $('#import');
        button.disabled = true;
        status.className = 'status';
        status.textContent = t('importing');
        const result = await api.invoke('accounts:import', select.value);
        button.disabled = false;
        if (result.ok) {
            status.className = 'status ok';
            status.textContent = t('importDone');
        } else {
            status.className = 'status error';
            status.textContent = result.reason === 'none' ? t('importNone', { browser }) : (result.detail || t('errGeneric'));
            status.title = result.detail || '';
        }
    });
}

// ---- About -------------------------------------------------------------------------

function renderEngine() {
    $('#engine-version').textContent = engine.version ? `yt-dlp ${engine.version}` : '—';
    const busy = engine.state === 'installing' || engine.state === 'checking';
    $('#engine-update').disabled = busy;
    if (busy) {
        $('#engine-status').className = 'status';
        $('#engine-status').textContent = t('checking');
    }
}

function setupAbout(version) {
    $('#app-version').textContent = t('version', { v: version });
    $('#engine-update').addEventListener('click', async () => {
        const status = $('#engine-status');
        const button = $('#engine-update');
        button.disabled = true;
        status.className = 'status';
        status.textContent = t('checking');
        const result = await api.invoke('engine:update');
        button.disabled = false;
        if (result.error) {
            status.className = 'status error';
            status.textContent = t('updateFailed');
            status.title = result.error;
        } else {
            status.className = 'status ok';
            status.textContent = result.updated ? t('updatedTo', { v: result.version }) : t('upToDate');
        }
    });
}

// ---- boot --------------------------------------------------------------------------

function buildTrafficLights(el) {
    const glyph = (d, fill) => `<svg viewBox="0 0 8 8"><path d="${d}" ${fill ? 'fill="currentColor"' : 'fill="none" stroke="currentColor" stroke-width="1.1" stroke-linecap="round"'}/></svg>`;
    el.innerHTML = `
        <button class="tl tl-close" data-action="close" aria-label="Close">${glyph('M2.2 2.2l3.6 3.6M5.8 2.2 2.2 5.8')}</button>
        <button class="tl tl-min" disabled aria-hidden="true"></button>
        <button class="tl tl-max" disabled aria-hidden="true"></button>`;
    el.addEventListener('click', (e) => {
        if (e.target.closest('[data-action="close"]')) api.invoke('window:control', 'close');
    });
}

async function boot() {
    const data = await api.invoke('app:bootstrap');
    document.body.classList.add(`platform-${data.platform}`);
    settings = data.settings;
    accounts = data.accounts;
    engine = data.engine;
    setLanguage(data.lang);

    buildTrafficLights($('#traffic-lights'));
    $$('[data-icon]').forEach((el) => el.insertAdjacentHTML('afterbegin', Icons.svg(el.dataset.icon)));
    applyStrings();
    setupGeneral();
    setupAccounts();
    setupPrivacy();
    setupAbout(data.version);
    renderSettings();
    renderAccounts();
    renderEngine();

    $$('.tab').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && sheetMode) closeSheet();
        else if (e.key === 'Escape' || ((e.ctrlKey || e.metaKey) && e.key === 'w')) api.invoke('window:control', 'close');
    });

    api.on('settings:tab', showTab);
    api.on('window:state', ({ focused }) => document.body.classList.toggle('window-inactive', !focused));
    api.on('settings:changed', (payload) => {
        settings = payload.settings;
        if (payload.lang !== lang) {
            setLanguage(payload.lang);
            applyStrings();
            renderAccounts();
            renderEngine();
            $('#app-version').textContent = t('version', { v: data.version });
        }
        renderSettings();
    });
    api.on('accounts:changed', (snapshot) => { accounts = snapshot; renderAccounts(); });
    api.on('engine:status', (status) => { engine = status; renderEngine(); });
}

boot();
