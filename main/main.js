const {
    app, BrowserWindow, Menu, Notification, clipboard, dialog, ipcMain, nativeImage, nativeTheme, protocol, screen, shell,
} = require('electron');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');

const { JsonStore } = require('./store');
const { Engine } = require('./engine');
const { Accounts } = require('./accounts');
const { Downloader } = require('./downloader');
const I18N = require('../src/shared/i18n');
const Links = require('../src/shared/links');

const ROOT = path.join(__dirname, '..');
const IS_MAC = process.platform === 'darwin';
const X_URL = /^https:\/\/(?:[\w-]+\.)?(?:x|twitter)\.com(?:\/|$)/;
const SIGN_IN_POPUP = /^https:\/\/(?:accounts\.google\.com|appleid\.apple\.com|api\.(?:x|twitter)\.com)\//;

// Downloaded files are played in-app through swell-media://job/<jobId>/<fileIndex>.
// `stream` lets the <video> element seek with range requests.
protocol.registerSchemesAsPrivileged([
    { scheme: 'swell-media', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true } },
]);

if (!app.requestSingleInstanceLock()) {
    app.quit();
} else {
    if (process.platform === 'win32') app.setAppUserModelId('com.kaptanoguz.swell');
    start();
}

/** One-time non-destructive migration from pre-rebrand userData folder. */
function migrateLegacyUserData(userData) {
    try {
        const markers = ['settings.json', 'accounts.json', 'history.json'];
        if (markers.some((m) => fs.existsSync(path.join(userData, m)))) return;
        const appData = app.getPath('appData');
        const candidates = [
            path.join(appData, 'Social Video Utility'),
            path.join(appData, 'social-video-utility'),
        ];
        const legacyDir = candidates.find((dir) => (
            path.resolve(dir) !== path.resolve(userData)
            && markers.some((m) => fs.existsSync(path.join(dir, m)))
        ));
        if (!legacyDir) return;
        fs.mkdirSync(userData, { recursive: true });
        for (const entry of [...markers, 'engine', 'Partitions']) {
            const src = path.join(legacyDir, entry);
            const dst = path.join(userData, entry);
            if (fs.existsSync(src) && !fs.existsSync(dst)) {
                fs.cpSync(src, dst, { recursive: true, errorOnExist: false });
            }
        }
    } catch (e) {
        console.error('Legacy data migration failed:', e.message);
    }
}

function start() {
    const userData = app.getPath('userData');
    migrateLegacyUserData(userData);

    const settings = new JsonStore(path.join(userData, 'settings.json'), {
        downloadDir: path.join(app.getPath('downloads'), 'Swell'),
        quality: 'best',
        concurrent: 3,
        skipDuplicates: true,
        clipboard: true,
        notify: true,
        theme: 'system',
        language: 'system',
        windowBounds: null,
        engineCheckedAt: 0,
        lock: null, // { salt, hash } when a launch password is set
    });
    const accounts = new Accounts(
        new JsonStore(path.join(userData, 'accounts.json'), { accounts: [], activePartition: null }),
        path.join(userData, 'tmp'),
    );
    const history = new JsonStore(path.join(userData, 'history.json'), { items: [] });
    const engine = new Engine(path.join(userData, 'engine'), settings);
    const downloader = new Downloader({ engine, accounts, settings, history });

    let mainWindow = null;
    let settingsWindow = null;
    let lastClipboard = '';
    let cachedIcon = null;

    const lang = () => I18N.resolve(settings.get('language'), app.getLocale());
    const t = (key, vars) => I18N.translator(lang())(key, vars);

    function getAppIcon() {
        if (cachedIcon) return cachedIcon;
        let icon = nativeImage.createFromPath(path.join(ROOT, 'build/icons/256x256.png'));
        if (icon.isEmpty()) icon = nativeImage.createFromPath(path.join(ROOT, 'build/icon.png'));
        cachedIcon = icon;
        return icon;
    }

    // ---- launch password ----------------------------------------------------
    // Only a salted scrypt hash is stored. Until it is entered, the windows can do
    // nothing but ask to unlock: no feed, no history, no media.

    let unlocked = !settings.get('lock');
    const failures = { count: 0, until: 0 };

    const hashPassword = (password, salt = crypto.randomBytes(16).toString('hex')) => ({
        salt,
        hash: crypto.scryptSync(String(password), salt, 32).toString('hex'),
    });
    function passwordMatches(password) {
        const lock = settings.get('lock');
        if (!lock) return true;
        const stored = Buffer.from(lock.hash, 'hex');
        const given = crypto.scryptSync(String(password ?? ''), lock.salt, 32);
        return stored.length === given.length && crypto.timingSafeEqual(given, stored);
    }
    /** Settings as the windows see them: never the hash itself. */
    function publicSettings() {
        const { lock, ...rest } = settings.get();
        return { ...rest, lockEnabled: !!lock };
    }

    // ---- windows ---------------------------------------------------------

    const chrome = () => (IS_MAC
        ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 18, y: 18 } }
        : { frame: false });
    const background = () => (nativeTheme.shouldUseDarkColors ? '#1e1e1e' : '#ffffff');
    const webPreferences = (extra = {}) => ({
        preload: path.join(ROOT, 'src/preload/app.js'),
        contextIsolation: true,
        sandbox: true,
        spellcheck: false,
        ...extra,
    });

    function appWindows() {
        return [mainWindow, settingsWindow].filter((w) => w && !w.isDestroyed());
    }

    function broadcast(channel, payload) {
        for (const w of appWindows()) w.webContents.send(channel, payload);
    }

    function toMain(channel, payload) {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
    }

    function restoredBounds() {
        const b = settings.get('windowBounds');
        if (!b) return { width: 1240, height: 820 };
        const visible = screen.getAllDisplays().some(({ workArea: a }) => (
            b.x + 100 > a.x && b.x < a.x + a.width - 100 && b.y >= a.y - 10 && b.y < a.y + a.height - 100
        ));
        return visible ? b : { width: b.width, height: b.height };
    }

    let progressTimer = null;

    function createMainWindow() {
        const bounds = restoredBounds();
        mainWindow = new BrowserWindow({
            ...bounds,
            minWidth: 880,
            minHeight: 580,
            show: false,
            title: 'Swell',
            backgroundColor: background(),
            icon: getAppIcon(),
            ...chrome(),
            webPreferences: webPreferences({ webviewTag: true }),
        });
        mainWindow.loadFile(path.join(ROOT, 'src/app/index.html'));
        mainWindow.once('ready-to-show', () => {
            if (!mainWindow || mainWindow.isDestroyed()) return;
            if (bounds.maximized) mainWindow.maximize();
            mainWindow.show();
        });

        const sendState = () => {
            if (mainWindow && !mainWindow.isDestroyed()) {
                toMain('window:state', { focused: mainWindow.isFocused(), maximized: mainWindow.isMaximized() });
            }
        };
        for (const ev of ['focus', 'blur', 'maximize', 'unmaximize']) mainWindow.on(ev, sendState);
        mainWindow.on('focus', offerClipboard);
        mainWindow.on('close', () => {
            if (mainWindow && !mainWindow.isDestroyed()) {
                settings.set({ windowBounds: { ...mainWindow.getNormalBounds(), maximized: mainWindow.isMaximized() } });
            }
        });
        mainWindow.on('closed', () => {
            clearTimeout(progressTimer);
            progressTimer = null;
            mainWindow = null;
            if (settingsWindow && !settingsWindow.isDestroyed()) settingsWindow.close();
        });
    }

    function openSettings(tab = 'general') {
        if (!unlocked) return;
        if (settingsWindow && !settingsWindow.isDestroyed()) {
            settingsWindow.webContents.send('settings:tab', tab);
            settingsWindow.show();
            settingsWindow.focus();
            return;
        }
        settingsWindow = new BrowserWindow({
            width: 640,
            height: 600,
            resizable: false,
            minimizable: false,
            maximizable: false,
            fullscreenable: false,
            show: false,
            title: t('settings'),
            backgroundColor: background(),
            icon: getAppIcon(),
            ...chrome(),
            webPreferences: webPreferences(),
        });
        settingsWindow.loadFile(path.join(ROOT, 'src/settings/index.html'), { query: { tab } });
        settingsWindow.once('ready-to-show', () => {
            if (settingsWindow && !settingsWindow.isDestroyed()) settingsWindow.show();
        });
        settingsWindow.on('focus', () => {
            if (settingsWindow && !settingsWindow.isDestroyed()) settingsWindow.webContents.send('window:state', { focused: true });
        });
        settingsWindow.on('blur', () => {
            if (settingsWindow && !settingsWindow.isDestroyed()) settingsWindow.webContents.send('window:state', { focused: false });
        });
        settingsWindow.on('closed', () => { settingsWindow = null; });
    }

    // ---- clipboard -------------------------------------------------------

    function offerClipboard() {
        if (!unlocked || !settings.get('clipboard')) return;
        const text = clipboard.readText();
        if (!text || text === lastClipboard) return;
        lastClipboard = text;
        const posts = Links.findPosts(text).filter((p) => !downloader.activeFor(p.id) && !downloader.existingFile(p.id));
        if (posts.length) toMain('clipboard:offer', posts);
    }

    // ---- menus -----------------------------------------------------------

    function command(name, arg) {
        if (!mainWindow || mainWindow.isDestroyed()) createMainWindow();
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        if (mainWindow.webContents.isLoading()) {
            mainWindow.webContents.once('did-finish-load', () => toMain('menu:command', { name, arg }));
        } else {
            toMain('menu:command', { name, arg });
        }
    }

    function buildAppMenu() {
        const template = [
            ...(IS_MAC ? [{ role: 'appMenu' }] : []),
            {
                label: 'File',
                submenu: [
                    { label: t('linkPlaceholder'), accelerator: 'CmdOrCtrl+L', click: () => command('focus-link') },
                    { label: `${t('download')} · ${t('fromClipboard')}`, accelerator: 'CmdOrCtrl+Shift+V', click: () => command('download-clipboard', clipboard.readText()) },
                    { type: 'separator' },
                    { label: t('settings'), accelerator: 'CmdOrCtrl+,', click: () => openSettings() },
                    { type: 'separator' },
                    { role: IS_MAC ? 'close' : 'quit' },
                ],
            },
            { role: 'editMenu' },
            {
                label: 'View',
                submenu: [
                    { label: t('browse'), accelerator: 'CmdOrCtrl+1', click: () => command('view', 'browse') },
                    { label: t('downloads'), accelerator: 'CmdOrCtrl+2', click: () => command('view', 'downloads') },
                    { type: 'separator' },
                    { label: t('back'), accelerator: IS_MAC ? 'Cmd+[' : 'Alt+Left', click: () => command('back') },
                    { label: t('forward'), accelerator: IS_MAC ? 'Cmd+]' : 'Alt+Right', click: () => command('forward') },
                    { label: t('reload'), accelerator: 'CmdOrCtrl+R', click: () => command('reload') },
                    { type: 'separator' },
                    { role: 'toggleDevTools', accelerator: 'CmdOrCtrl+Alt+I', visible: !app.isPackaged },
                ],
            },
            { role: 'windowMenu' },
        ];
        Menu.setApplicationMenu(Menu.buildFromTemplate(template));
    }

    function showContextMenu(contents, params) {
        const items = [];
        const post = params.linkURL && Links.parsePost(params.linkURL);
        if (post) {
            items.push({
                label: t('downloadLinkedPost'),
                click: () => toMain('enqueue:result', downloader.enqueue([{ url: post.url }])),
            });
        }
        if (params.linkURL && /^https?:/.test(params.linkURL)) {
            items.push(
                { label: t('copyLink'), click: () => clipboard.writeText(params.linkURL) },
                { label: t('openInBrowser'), click: () => shell.openExternal(params.linkURL) },
            );
        }
        if (params.isEditable) {
            if (items.length) items.push({ type: 'separator' });
            items.push(
                { label: t('cut'), role: 'cut', enabled: params.editFlags.canCut },
                { label: t('copy'), role: 'copy', enabled: params.editFlags.canCopy },
                { label: t('paste'), role: 'paste', enabled: params.editFlags.canPaste },
                { type: 'separator' },
                { label: t('selectAll'), role: 'selectAll' },
            );
        } else if (params.selectionText) {
            if (items.length) items.push({ type: 'separator' });
            items.push({ label: t('copy'), role: 'copy' });
        }
        if (items.length) Menu.buildFromTemplate(items).popup({ window: BrowserWindow.fromWebContents(contents.hostWebContents || contents) });
    }

    app.on('web-contents-created', (_e, contents) => {
        contents.on('context-menu', (_ev, params) => showContextMenu(contents, params));

        // Every <webview> gets our preload and nothing else; only X may load in one.
        contents.on('will-attach-webview', (event, prefs, params) => {
            delete prefs.preloadURL;
            prefs.preload = path.join(ROOT, 'src/preload/webview.js');
            prefs.contextIsolation = true;
            prefs.nodeIntegration = false;
            prefs.sandbox = true;
            if (!X_URL.test(params.src)) event.preventDefault();
        });

        if (contents.getType() === 'webview') {
            contents.setWindowOpenHandler(({ url }) => {
                if (SIGN_IN_POPUP.test(url)) {
                    return { action: 'allow', overrideBrowserWindowOptions: { width: 520, height: 680, autoHideMenuBar: true, icon: getAppIcon() } };
                }
                if (X_URL.test(url)) contents.loadURL(url);
                else if (/^https?:/.test(url)) shell.openExternal(url);
                return { action: 'deny' };
            });
            contents.on('will-navigate', (event, url) => {
                if (!X_URL.test(url) && !SIGN_IN_POPUP.test(url)) {
                    event.preventDefault();
                    if (/^https?:/.test(url)) shell.openExternal(url);
                }
            });
        }
    });

    // ---- downloader → UI -------------------------------------------------

    downloader.on('job', (job) => {
        toMain('jobs:job', job);
        if (!progressTimer) {
            progressTimer = setTimeout(() => {
                progressTimer = null;
                if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setProgressBar(downloader.overallProgress());
            }, 300);
        }
    });
    downloader.on('removed', (id) => toMain('jobs:removed', id));
    downloader.on('reset', (list) => toMain('jobs:reset', list));

    function notify(titleKey, job) {
        if (!settings.get('notify') || !Notification.isSupported()) return;
        if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused()) return;
        const n = new Notification({
            title: t(titleKey),
            body: job.title || (job.user && job.user !== 'i' ? `@${job.user}` : job.url),
            icon: getAppIcon(),
        });
        n.on('click', () => {
            if (job.status === 'done') command('play', job.id);
            else command('view', 'downloads');
        });
        n.show();
    }
    downloader.on('finished', (job) => { if (!job.duplicate) notify('notifyDone', job); });
    downloader.on('failed', (job) => notify('notifyFailed', job));

    accounts.on('change', (snapshot) => broadcast('accounts:changed', snapshot));
    engine.on('status', (status) => broadcast('engine:status', status));

    // ---- IPC -------------------------------------------------------------

    const OPEN_WHILE_LOCKED = new Set(['app:bootstrap', 'window:control', 'lock:unlock']);
    const handle = (channel, fn) => ipcMain.handle(channel, (event, ...args) => {
        if (!unlocked && !OPEN_WHILE_LOCKED.has(channel)) throw new Error('locked');
        return fn(...args, event);
    });

    handle('app:bootstrap', () => (!unlocked ? {
        locked: true,
        version: app.getVersion(),
        platform: process.platform,
        lang: lang(),
    } : {
        version: app.getVersion(),
        platform: process.platform,
        lang: lang(),
        settings: publicSettings(),
        accounts: accounts.snapshot(),
        jobs: downloader.list(),
        engine: engine.status,
    }));

    handle('window:control', (action, event) => {
        const win = BrowserWindow.fromWebContents(event.sender);
        if (!win) return;
        if (action === 'close') win.close();
        else if (action === 'minimize') win.minimize();
        else if (action === 'maximize') (win.isMaximized() ? win.unmaximize() : win.maximize());
    });

    const SETTING_KEYS = new Set(['quality', 'concurrent', 'skipDuplicates', 'clipboard', 'notify', 'theme', 'language']);
    function applySettings(patch) {
        const clean = Object.fromEntries(Object.entries(patch).filter(([k]) => SETTING_KEYS.has(k)));
        settings.set(clean);
        if ('theme' in clean) nativeTheme.themeSource = clean.theme;
        if ('language' in clean) buildAppMenu();
        if ('concurrent' in clean) downloader.pump();
        broadcast('settings:changed', { settings: publicSettings(), lang: lang() });
    }
    handle('settings:set', applySettings);
    handle('settings:open', (tab) => openSettings(tab));
    handle('settings:choose-folder', async (event) => {
        const win = BrowserWindow.fromWebContents(event.sender);
        const result = await dialog.showOpenDialog(win, {
            properties: ['openDirectory', 'createDirectory'],
            defaultPath: settings.get('downloadDir'),
        });
        if (result.canceled || !result.filePaths[0]) return null;
        settings.set({ downloadDir: result.filePaths[0] });
        broadcast('settings:changed', { settings: publicSettings(), lang: lang() });
        return result.filePaths[0];
    });

    /** After every 5 wrong passwords the wait doubles: 30 s, 60 s, 120 s… */
    handle('lock:unlock', (password) => {
        if (unlocked) return { ok: true };
        const now = Date.now();
        if (now < failures.until) return { ok: false, wait: Math.ceil((failures.until - now) / 1000) };
        if (passwordMatches(password)) {
            unlocked = true;
            failures.count = 0;
            return { ok: true };
        }
        failures.count++;
        if (failures.count % 5 === 0) {
            failures.until = now + 30000 * 2 ** (failures.count / 5 - 1);
            return { ok: false, wait: Math.ceil((failures.until - now) / 1000) };
        }
        return { ok: false };
    });

    /** Sets, changes (next) or removes (next === null) the launch password. */
    handle('lock:set', ({ current, next }) => {
        if (settings.get('lock') && !passwordMatches(current)) return { ok: false, error: 'wrong' };
        if (next !== null && String(next).length < 4) return { ok: false, error: 'short' };
        settings.set({ lock: next === null ? null : hashPassword(next) });
        settings.flush();
        broadcast('settings:changed', { settings: publicSettings(), lang: lang() });
        return { ok: true };
    });

    handle('accounts:switch', (id) => accounts.switchTo(id));
    handle('accounts:new', () => {
        const partition = accounts.startNew();
        command('sign-in');
        return partition;
    });
    handle('accounts:profile', (partition, profile) => accounts.reportProfile(partition, profile));
    handle('accounts:remove', async (id, event) => {
        const account = accounts.snapshot().accounts.find((a) => a.id === id);
        if (!account) return false;
        const { response } = await dialog.showMessageBox(BrowserWindow.fromWebContents(event.sender), {
            type: 'warning',
            buttons: [t('removeAccount'), t('cancel')],
            defaultId: 1,
            cancelId: 1,
            message: t('removeAccountTitle', { name: `@${account.username}` }),
            detail: t('removeAccountBody'),
        });
        if (response !== 0) return false;
        await accounts.remove(id);
        return true;
    });
    handle('accounts:import', async (browser) => {
        await engine.ensureReady();
        if (!engine.current) return { ok: false, reason: 'error', detail: t('errEngine') };
        const result = await accounts.importFromBrowser(engine, browser);
        if (result.ok) command('view', 'browse');
        return result;
    });

    handle('jobs:enqueue', (items, opts) => downloader.enqueue(items, opts));
    handle('jobs:cancel', (id) => downloader.cancel(id));
    handle('jobs:retry', (id) => downloader.retry(id));
    handle('jobs:remove', (id) => downloader.remove(id));
    handle('jobs:clear', () => downloader.clearFinished());

    function isInsideDownloadDir(file) {
        const dir = path.resolve(settings.get('downloadDir'));
        const resolved = path.resolve(file);
        const rel = path.relative(dir, resolved);
        return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
    }

    function isKnownJobFile(file) {
        const resolved = path.resolve(file);
        for (const job of downloader.jobs.values()) {
            if (job.existing && path.resolve(job.existing) === resolved) return true;
            if (Array.isArray(job.files) && job.files.some((f) => path.resolve(f) === resolved)) return true;
        }
        return false;
    }

    const isOurFile = (file) => typeof file === 'string' && fs.existsSync(file) && (isKnownJobFile(file) || isInsideDownloadDir(file));
    handle('file:open', (file) => isOurFile(file) && shell.openPath(file));
    handle('file:reveal', (file) => isOurFile(file) && shell.showItemInFolder(file));
    handle('folder:open', () => {
        const dir = settings.get('downloadDir');
        fs.mkdirSync(dir, { recursive: true });
        return shell.openPath(dir);
    });
    handle('clipboard:write', (text) => clipboard.writeText(String(text)));

    handle('engine:update', async () => {
        try {
            return await engine.update();
        } catch (e) {
            return { error: e.message };
        }
    });

    // ---- media ------------------------------------------------------------

    const MIME = { '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };

    function toWebStream(stream) {
        stream.on('error', () => {});
        return Readable.toWeb(stream);
    }

    /** Serves a file with byte-range support, which <video> needs for seeking. */
    async function serveFile(file, range) {
        let stat;
        try {
            stat = await fs.promises.stat(file);
        } catch {
            return new Response('Not found', { status: 404 });
        }
        if (!stat.isFile()) return new Response('Not found', { status: 404 });
        const { size } = stat;
        const headers = {
            'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
            'Accept-Ranges': 'bytes',
        };
        const m = /^bytes=(\d*)-(\d*)$/.exec(range || '');
        if (!m || (!m[1] && !m[2])) {
            return new Response(toWebStream(fs.createReadStream(file)), { status: 200, headers: { ...headers, 'Content-Length': String(size) } });
        }
        let start = m[1] ? Number(m[1]) : size - Number(m[2]);
        let end = m[1] && m[2] ? Number(m[2]) : size - 1;
        start = Math.max(0, start);
        end = Math.min(end, size - 1);
        if (start > end) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
        return new Response(toWebStream(fs.createReadStream(file, { start, end })), {
            status: 206,
            headers: { ...headers, 'Content-Length': String(end - start + 1), 'Content-Range': `bytes ${start}-${end}/${size}` },
        });
    }

    // ---- lifecycle -------------------------------------------------------

    app.on('second-instance', (_e, argv) => {
        if (!mainWindow || mainWindow.isDestroyed()) createMainWindow();
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.focus();
        const posts = Links.findPosts(argv.join(' '));
        if (unlocked && posts.length) {
            const results = downloader.enqueue(posts.map((p) => ({ url: p.url })));
            if (mainWindow.webContents.isLoading()) {
                mainWindow.webContents.once('did-finish-load', () => toMain('enqueue:result', results));
            } else {
                toMain('enqueue:result', results);
            }
        }
    });

    app.whenReady().then(() => {
        if (IS_MAC && app.dock && !app.isPackaged) app.dock.setIcon(getAppIcon());

        // Only files that belong to a download in the list can be served; the URL never carries a path.
        protocol.handle('swell-media', (request) => {
            const url = new URL(request.url);
            const [, id, index] = url.pathname.split('/');
            const file = unlocked && url.hostname === 'job' && downloader.jobs.get(id)?.files?.[Number(index)];
            if (!file) return new Response('Not found', { status: 404 });
            return serveFile(file, request.headers.get('range'));
        });

        nativeTheme.themeSource = settings.get('theme');
        buildAppMenu();
        createMainWindow();
        engine.ensureReady().catch(() => {});
        app.on('activate', () => { if (!mainWindow) createMainWindow(); });
    });

    app.on('window-all-closed', () => {
        if (!IS_MAC) app.quit();
    });

    app.on('before-quit', () => {
        clearTimeout(progressTimer);
        progressTimer = null;
        downloader.shutdown();
        settings.flush();
        history.flush();
        accounts.store.flush();
    });
}
