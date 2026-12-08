const { net } = require('electron');
const { execFile, spawn } = require('child_process');
const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');

const LATEST_API = 'https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest';
const assetUrl = (name) => `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${name}`;

// A system yt-dlp older than this is assumed to be broken for X, which changes often.
const STALE_DAYS = 90;
const UPDATE_EVERY_MS = 3 * 24 * 60 * 60 * 1000;

function run(cmd, args, timeout = 20000) {
    return new Promise((resolve) => {
        execFile(cmd, args, { timeout, windowsHide: true }, (err, stdout) => {
            resolve(err ? null : String(stdout).trim());
        });
    });
}

function versionAgeDays(version) {
    const m = /^(\d{4})\.(\d{2})\.(\d{2})/.exec(version || '');
    if (!m) return Infinity;
    return (Date.now() - Date.UTC(+m[1], +m[2] - 1, +m[3])) / 86400000;
}

/**
 * Finds a working yt-dlp and keeps an app-managed copy up to date.
 * Preference: the managed copy in the app's data folder, then one on PATH.
 */
class Engine extends EventEmitter {
    constructor(dir, settings) {
        super();
        this.dir = dir;
        this.settings = settings;
        this.current = null;      // { cmd, prefix, version, source }
        this.state = 'checking';  // checking | ready | installing | missing
        this.ready = null;
    }

    get status() {
        return {
            state: this.state,
            version: this.current?.version ?? null,
            source: this.current?.source ?? null,
        };
    }

    setState(state) {
        this.state = state;
        this.emit('status', this.status);
    }

    async assetName() {
        if (process.platform === 'win32') return 'yt-dlp.exe';
        if (process.platform === 'darwin') return 'yt-dlp_macos';
        // The zipapp is ~3 MB and only needs Python; the standalone build is ~35 MB.
        return (await run('python3', ['--version'])) ? 'yt-dlp' : 'yt-dlp_linux';
    }

    managedPath(asset) {
        return path.join(this.dir, asset);
    }

    async probe(cmd, prefix, source) {
        const version = await run(cmd, [...prefix, '--version']);
        return version ? { cmd, prefix, version, source } : null;
    }

    async probeManaged() {
        for (const asset of ['yt-dlp', 'yt-dlp_linux', 'yt-dlp_macos', 'yt-dlp.exe']) {
            const file = this.managedPath(asset);
            if (!fs.existsSync(file)) continue;
            const found = asset === 'yt-dlp' && process.platform !== 'win32'
                ? await this.probe('python3', [file], 'managed')
                : await this.probe(file, [], 'managed');
            if (found) return found;
        }
        return null;
    }

    /** Resolves once some engine is usable (or definitely isn't). Safe to call repeatedly. */
    ensureReady() {
        if (this.current && this.state === 'ready') return Promise.resolve(this.current);
        if (!this.ready) this.ready = this.prepare().finally(() => { this.ready = null; });
        return this.ready;
    }

    async prepare() {
        this.setState('checking');
        this.current = await this.probeManaged();
        if (!this.current) {
            const system = await this.probe('yt-dlp', [], 'system');
            if (system && versionAgeDays(system.version) < STALE_DAYS) {
                this.current = system;
            } else {
                try {
                    await this.install();
                } catch (e) {
                    console.error('Engine install failed:', e.message);
                    this.current = system; // an old engine still beats none
                }
            }
        }
        this.setState(this.current ? 'ready' : 'missing');

        const last = this.settings.get('engineCheckedAt') || 0;
        if (this.current?.source === 'managed' && Date.now() - last > UPDATE_EVERY_MS) {
            this.update().catch(() => {});
        }
        return this.current;
    }

    async latestVersion() {
        const res = await net.fetch(LATEST_API, { headers: { Accept: 'application/vnd.github+json' } });
        if (!res.ok) throw new Error(`GitHub responded ${res.status}`);
        const { tag_name: tag } = await res.json();
        return tag;
    }

    async install() {
        this.setState('installing');
        try {
            const asset = await this.assetName();
            const res = await net.fetch(assetUrl(asset));
            if (!res.ok) throw new Error(`Download failed (${res.status})`);
            const bytes = Buffer.from(await res.arrayBuffer());

            await fs.promises.mkdir(this.dir, { recursive: true });
            const target = this.managedPath(asset);
            const tmp = `${target}.download`;
            await fs.promises.writeFile(tmp, bytes, { mode: 0o755 });

            const isZipapp = asset === 'yt-dlp' && process.platform !== 'win32';
            const probed = isZipapp
                ? await this.probe('python3', [tmp], 'managed')
                : await this.probe(tmp, [], 'managed');
            if (!probed) {
                await fs.promises.rm(tmp, { force: true });
                throw new Error('Downloaded engine does not run');
            }
            await fs.promises.rename(tmp, target);
            this.current = {
                cmd: isZipapp ? 'python3' : target,
                prefix: isZipapp ? [target] : [],
                version: probed.version,
                source: 'managed',
            };
            this.settings.set({ engineCheckedAt: Date.now() });
            this.setState('ready');
            return this.current.version;
        } catch (e) {
            this.setState(this.current ? 'ready' : 'missing');
            throw e;
        }
    }

    /** Returns { updated, version }. Installs a managed copy if only a system one exists. */
    async update() {
        const latest = await this.latestVersion();
        this.settings.set({ engineCheckedAt: Date.now() });
        if (this.current?.source === 'managed' && this.current.version === latest) {
            return { updated: false, version: latest };
        }
        const version = await this.install();
        return { updated: true, version };
    }

    spawn(args) {
        if (!this.current) throw new Error('engine-missing');
        return spawn(this.current.cmd, [...this.current.prefix, ...args], { windowsHide: true });
    }
}

module.exports = { Engine };
