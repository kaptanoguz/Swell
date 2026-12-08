const { session } = require('electron');
const { EventEmitter } = require('events');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const X_DOMAINS = ['x.com', 'twitter.com'];
const isXDomain = (domain) => {
    const d = domain.replace(/^\./, '');
    return X_DOMAINS.some((x) => d === x || d.endsWith(`.${x}`));
};
const hasSession = (cookies) => cookies.some((c) => c.name === 'auth_token');

function toNetscape(cookies) {
    const lines = ['# Netscape HTTP Cookie File', ''];
    for (const c of cookies) {
        const domain = c.hostOnly === false && !c.domain.startsWith('.') ? `.${c.domain}` : c.domain;
        const prefix = c.httpOnly ? '#HttpOnly_' : '';
        const sub = domain.startsWith('.') ? 'TRUE' : 'FALSE';
        const expiry = c.expirationDate ? Math.floor(c.expirationDate) : 0;
        lines.push([prefix + domain, sub, c.path || '/', c.secure ? 'TRUE' : 'FALSE', expiry, c.name, c.value].join('\t'));
    }
    return `${lines.join('\n')}\n`;
}

function parseNetscape(text) {
    const cookies = [];
    for (let line of text.split(/\r?\n/)) {
        let httpOnly = false;
        if (line.startsWith('#HttpOnly_')) {
            httpOnly = true;
            line = line.slice('#HttpOnly_'.length);
        } else if (line.startsWith('#') || !line.trim()) {
            continue;
        }
        const [domain, , cpath, secure, expiry, name, value = ''] = line.split('\t');
        if (!domain || !name) continue;
        cookies.push({ domain, path: cpath || '/', secure: secure === 'TRUE', expirationDate: Number(expiry) || 0, name, value, httpOnly });
    }
    return cookies;
}

/**
 * Accounts are separate persistent browser sessions ("partitions").
 * The active partition is what the Browse view shows and what downloads use.
 */
class Accounts extends EventEmitter {
    constructor(store, tmpDir) {
        super();
        this.store = store;
        this.tmpDir = tmpDir;
        if (!store.get('activePartition')) store.set({ activePartition: Accounts.newPartition() });
        this.cleanupTmp();
    }

    static newPartition() {
        return `persist:swell-${crypto.randomBytes(5).toString('hex')}`;
    }

    async cleanupTmp() {
        try {
            const entries = await fs.promises.readdir(this.tmpDir);
            await Promise.all(entries
                .filter((name) => /^(?:cookies|import)-.*\.txt$/.test(name))
                .map((name) => fs.promises.rm(path.join(this.tmpDir, name), { force: true })));
        } catch { /* tmpDir may not exist yet */ }
    }

    get activePartition() {
        return this.store.get('activePartition');
    }

    snapshot() {
        return { accounts: this.store.get('accounts'), activePartition: this.activePartition };
    }

    changed() {
        this.emit('change', this.snapshot());
    }

    setActive(partition) {
        this.store.set({ activePartition: partition });
        this.changed();
    }

    switchTo(id) {
        const account = this.store.get('accounts').find((a) => a.id === id);
        if (account) this.setActive(account.partition);
    }

    /** A fresh, empty session for signing in to another account. */
    startNew() {
        const pending = this.store.get('accounts').some((a) => a.partition === this.activePartition);
        if (pending) this.setActive(Accounts.newPartition());
        return this.activePartition;
    }

    reportProfile(partition, profile) {
        if (!profile?.username) return;
        const accounts = [...this.store.get('accounts')];
        const fields = {
            username: profile.username,
            displayName: profile.displayName || profile.username,
            avatarUrl: profile.avatarUrl || null,
        };
        let account = accounts.find((a) => a.partition === partition);
        if (account) {
            const same = account.username === fields.username && account.displayName === fields.displayName && account.avatarUrl === fields.avatarUrl;
            if (same) return;
            Object.assign(account, fields);
        } else {
            account = accounts.find((a) => a.username === fields.username);
            if (account) {
                // Signed in to the same account again in a new session: keep one entry.
                session.fromPartition(account.partition).clearStorageData().catch(() => {});
                Object.assign(account, fields, { partition });
            } else {
                accounts.push({ id: crypto.randomBytes(6).toString('hex'), partition, ...fields, addedAt: Date.now() });
            }
        }
        this.store.set({ accounts });
        this.changed();
    }

    async remove(id) {
        const accounts = this.store.get('accounts');
        const account = accounts.find((a) => a.id === id);
        if (!account) return;
        await session.fromPartition(account.partition).clearStorageData().catch(() => {});
        const rest = accounts.filter((a) => a.id !== id);
        this.store.set({ accounts: rest });
        if (this.activePartition === account.partition) {
            this.setActive(rest[0]?.partition || Accounts.newPartition());
        } else {
            this.changed();
        }
    }

    /** Writes the partition's X cookies to a private temp file; returns its path, or null when signed out. */
    async exportCookies(partition) {
        const all = await session.fromPartition(partition).cookies.get({});
        const cookies = all.filter((c) => isXDomain(c.domain));
        if (!hasSession(cookies)) return null;
        await fs.promises.mkdir(this.tmpDir, { recursive: true, mode: 0o700 });
        const file = path.join(this.tmpDir, `cookies-${crypto.randomBytes(6).toString('hex')}.txt`);
        await fs.promises.writeFile(file, toNetscape(cookies), { mode: 0o600 });
        return file;
    }

    /** Copies an X session from an installed browser into a new account. */
    async importFromBrowser(engine, browser) {
        await fs.promises.mkdir(this.tmpDir, { recursive: true, mode: 0o700 });
        const file = path.join(this.tmpDir, `import-${crypto.randomBytes(6).toString('hex')}.txt`);
        let stderr = '';
        try {
            await new Promise((resolve) => {
                // Without a URL yt-dlp exits early, but still writes the browser's cookies to --cookies.
                const child = engine.spawn(['--cookies-from-browser', browser, '--cookies', file]);
                let done = false;
                const finish = () => {
                    if (done) return;
                    done = true;
                    clearTimeout(timer);
                    resolve();
                };
                const timer = setTimeout(() => {
                    stderr += '\nERROR: Timed out reading browser cookies';
                    try { child.kill(); } catch { /* ignore */ }
                    finish();
                }, 30000);
                child.stderr.on('data', (d) => { stderr += d; });
                child.on('error', finish);
                child.on('close', finish);
            });
            const text = await fs.promises.readFile(file, 'utf8').catch(() => '');
            const cookies = parseNetscape(text).filter((c) => isXDomain(c.domain));
            if (!hasSession(cookies)) {
                const detail = (stderr.match(/ERROR: (.+)/) || [])[1];
                return { ok: false, reason: detail ? 'error' : 'none', detail };
            }
            const partition = Accounts.newPartition();
            const ses = session.fromPartition(partition);
            await Promise.all(cookies.map((c) => {
                const host = c.domain.replace(/^\./, '');
                const cookie = {
                    url: `https://${host}${c.path}`,
                    name: c.name,
                    value: c.value,
                    path: c.path,
                    secure: c.secure,
                    httpOnly: c.httpOnly,
                };
                if (c.domain.startsWith('.')) cookie.domain = c.domain;
                if (c.expirationDate > 0) cookie.expirationDate = c.expirationDate;
                return ses.cookies.set(cookie).catch(() => {});
            }));
            this.setActive(partition);
            return { ok: true };
        } finally {
            await fs.promises.rm(file, { force: true }).catch(() => {});
        }
    }
}

module.exports = { Accounts };
