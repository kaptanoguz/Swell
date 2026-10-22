const { net } = require('electron');
const { EventEmitter } = require('events');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const Links = require('../src/shared/links');

// X serves progressive MP4s with audio, so no ffmpeg merge is needed.
const FORMATS = {
    best: 'best[ext=mp4]/best',
    1080: 'best[ext=mp4][height<=1080]/best[height<=1080]/best',
    720: 'best[ext=mp4][height<=720]/best[height<=720]/best',
    480: 'best[ext=mp4][height<=480]/best[height<=480]/best',
};

const ACTIVE = new Set(['queued', 'preparing', 'downloading']);
const MAX_HISTORY = 500;
const NO_VIDEO = /No video could be found|No video formats found|There's no video in this/i;

function classify(stderr) {
    if (/sign in|log ?in|authenticat|NSFW|age.?restrict|protected|HTTP Error 40[13]/i.test(stderr)) return 'login';
    if (/HTTP Error 404|not found|unavailable|suspended|deleted|does not exist|no longer exists/i.test(stderr)) return 'unavailable';
    if (/timed out|timeout|connection|network|getaddrinfo|name resolution|resolve host|unreachable|SSL|EOF occurred/i.test(stderr)) return 'network';
    return 'generic';
}

const safeName = (s) => String(s || 'x').replace(/[\\/:*?"<>|\r\n\t]+/g, '_').trim().slice(0, 80) || 'x';
const num = (s) => (s === undefined || s === 'NA' || s === 'None' ? null : Number(s) || null);

function cleanTitle(meta) {
    const text = (meta.description || meta.title || '').replace(/https?:\/\/t\.co\/\S+/g, '').trim();
    const line = text.split('\n').find((l) => l.trim()) || '';
    return line.length > 140 ? `${line.slice(0, 139)}…` : line;
}

/** Turns any pbs.twimg.com/media URL into its original-size variant. */
function originalImage(src) {
    try {
        const u = new URL(src);
        const ext = (u.pathname.match(/\.(jpg|jpeg|png|webp)$/i) || [])[1];
        const format = u.searchParams.get('format') || ext || 'jpg';
        u.pathname = u.pathname.replace(/\.(jpg|jpeg|png|webp)$/i, '');
        u.search = '';
        u.searchParams.set('format', format);
        u.searchParams.set('name', 'orig');
        return { url: u.toString(), ext: format === 'jpeg' ? 'jpg' : format };
    } catch {
        return null;
    }
}

/** X's public embed endpoint: works without signing in for public posts. */
async function fetchEmbed(id) {
    const token = ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, '');
    const res = await net.fetch(`https://cdn.syndication.twimg.com/tweet-result?id=${id}&lang=en&token=${token}`);
    if (!res.ok) throw new Error(`embed ${res.status}`);
    return res.json();
}

class Downloader extends EventEmitter {
    constructor({ engine, accounts, settings, history }) {
        super();
        this.engine = engine;
        this.accounts = accounts;
        this.settings = settings;
        this.history = history;
        this.jobs = new Map();
        this.children = new Map();
        this.lastEmit = new Map();
        this.dirCache = null;
        for (const job of history.get('items')) this.jobs.set(job.id, job);
    }

    // ---- queries -------------------------------------------------------

    list() {
        return [...this.jobs.values()].sort((a, b) => b.createdAt - a.createdAt).map((j) => this.view(j));
    }

    view(job) {
        const { partition, images, ...rest } = job;
        return rest;
    }

    activeFor(tweetId) {
        return [...this.jobs.values()].find((j) => j.tweetId === tweetId && ACTIVE.has(j.status));
    }

    filesInDir(dir) {
        try {
            const mtime = fs.statSync(dir).mtimeMs;
            if (!this.dirCache || this.dirCache.dir !== dir || this.dirCache.mtime !== mtime) {
                this.dirCache = { dir, mtime, names: fs.readdirSync(dir) };
            }
            return this.dirCache.names;
        } catch {
            return [];
        }
    }

    /** A file on disk that already holds this post, if any. */
    existingFile(tweetId) {
        for (const job of this.jobs.values()) {
            if (job.tweetId !== tweetId || job.status !== 'done') continue;
            const file = job.files.find((f) => fs.existsSync(f));
            if (file) return file;
        }
        const dir = this.settings.get('downloadDir');
        const name = this.filesInDir(dir).find((n) => n.includes(`_${tweetId}`) && !/\.(part|ytdl)$/.test(n));
        return name ? path.join(dir, name) : null;
    }

    /** Overall progress of running downloads (0–1), or -1 when idle. For the taskbar. */
    overallProgress() {
        const active = [...this.jobs.values()].filter((j) => ACTIVE.has(j.status));
        if (!active.length) return -1;
        return active.reduce((sum, j) => sum + (j.progress || 0), 0) / active.length;
    }

    // ---- commands ------------------------------------------------------

    /**
     * items: [{ url, images? }]. Returns one result per item:
     * { status: 'queued' | 'active' | 'duplicate' | 'invalid', jobId?, file? }
     */
    enqueue(items, { force = false } = {}) {
        const results = items.map((item) => {
            const post = Links.parsePost(item.url);
            if (!post) return { status: 'invalid' };

            const active = this.activeFor(post.id);
            if (active) return { status: 'active', jobId: active.id };

            if (!force && this.settings.get('skipDuplicates')) {
                const file = this.existingFile(post.id);
                if (file) return { status: 'duplicate', file, url: post.url };
            }

            // Re-use a finished entry for the same post so the list doesn't fill with copies.
            let job = [...this.jobs.values()].find((j) => j.tweetId === post.id);
            if (!job) {
                job = { id: crypto.randomBytes(6).toString('hex'), tweetId: post.id, createdAt: Date.now() };
                this.jobs.set(job.id, job);
            }
            Object.assign(job, this.freshState(), {
                force,
                url: post.url,
                user: post.user,
                partition: this.accounts.activePartition,
                images: item.images || [],
                createdAt: Date.now(),
            });
            this.emitJob(job, true);
            return { status: 'queued', jobId: job.id };
        });
        this.pump();
        return results;
    }

    freshState() {
        return {
            status: 'queued', progress: 0, downloaded: null, total: null, speed: null, eta: null,
            part: null, files: [], size: null, error: null, errorDetail: null, finishedAt: null,
            kind: null, title: null, uploader: null, thumbnail: null, existing: null, duplicate: false,
        };
    }

    cancel(id) {
        const job = this.jobs.get(id);
        if (!job || !ACTIVE.has(job.status)) return;
        job.status = 'canceled';
        const child = this.children.get(id);
        if (child) child.kill();
        this.emitJob(job, true);
        this.save();
        this.pump();
    }

    retry(id) {
        const job = this.jobs.get(id);
        if (!job || ACTIVE.has(job.status)) return;
        this.enqueue([{ url: job.url, images: job.images }], { force: true });
    }

    remove(id) {
        this.cancel(id);
        if (this.jobs.delete(id)) {
            this.emit('removed', id);
            this.save();
        }
    }

    clearFinished() {
        for (const [id, job] of this.jobs) if (!ACTIVE.has(job.status)) this.jobs.delete(id);
        this.emit('reset', this.list());
        this.save();
    }

    /** On quit: unfinished downloads are recorded as canceled, not failed. */
    shutdown() {
        for (const job of this.jobs.values()) {
            if (ACTIVE.has(job.status)) job.status = 'canceled';
        }
        for (const child of this.children.values()) child.kill();
        this.save();
        this.history.flush();
    }

    // ---- running -------------------------------------------------------

    pump() {
        const limit = Math.max(1, Number(this.settings.get('concurrent')) || 3);
        const queued = [...this.jobs.values()].filter((j) => j.status === 'queued').sort((a, b) => a.createdAt - b.createdAt);
        let running = [...this.jobs.values()].filter((j) => j.status === 'preparing' || j.status === 'downloading').length;
        for (const job of queued) {
            if (running >= limit) break;
            running++;
            this.start(job);
        }
    }

    async start(job) {
        job.status = 'preparing';
        this.emitJob(job, true);

        await this.engine.ensureReady();
        if (job.status !== 'preparing') return; // canceled meanwhile
        if (!this.engine.current) return this.fail(job, 'engine');

        const dir = this.settings.get('downloadDir');
        let cookieFile = null;
        try {
            fs.mkdirSync(dir, { recursive: true });
            cookieFile = await this.accounts.exportCookies(job.partition);
        } catch (e) {
            return this.fail(job, 'generic', e.message);
        }

        const args = [
            '--newline', '--no-colors', '--progress', '--no-simulate', '--no-mtime',
            '--retries', '10', '--fragment-retries', '10', '--socket-timeout', '30',
            '-f', FORMATS[this.settings.get('quality')] || FORMATS.best,
            '-o', path.join(dir, '%(uploader).60B_%(display_id)s%(playlist_index&_{}|)s.%(ext)s'),
            '--progress-template', 'download:[svu:progress] %(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.total_bytes_estimate)s %(progress.speed)s %(progress.eta)s',
            '--print', 'before_dl:[svu:meta] %(.{id,title,description,uploader,thumbnail,playlist_index,n_entries,height})j',
            '--print', 'after_move:[svu:file] %(filepath)s',
        ];
        if (cookieFile) args.push('--cookies', cookieFile);
        args.push(job.url);

        let child;
        try {
            child = this.engine.spawn(args);
        } catch {
            return this.fail(job, 'engine');
        }
        this.children.set(job.id, child);

        let stderr = '';
        let buffer = '';
        child.stdout.on('data', (chunk) => {
            buffer += chunk;
            const lines = buffer.split('\n');
            buffer = lines.pop();
            for (const line of lines) this.onLine(job, line.trim());
        });
        child.stderr.on('data', (chunk) => { stderr += chunk; });

        child.on('error', () => { stderr += '\nERROR: engine failed to start'; });
        child.on('close', async (code) => {
            this.children.delete(job.id);
            if (cookieFile) fs.rmSync(cookieFile, { force: true });

            // Warnings also go to stderr; judge the failure by its ERROR lines only.
            const errors = (stderr.match(/^ERROR: .+$/gm) || []).join('\n') || stderr;
            if (job.status === 'canceled') {
                this.removePartials(job, dir);
            } else if (job.existing) {
                job.files = [job.existing];
                job.duplicate = true;
                this.finish(job);
            } else if (code === 0 && job.files.length) {
                this.finish(job);
            } else if (NO_VIDEO.test(errors)) {
                await this.downloadPhotos(job, dir).catch((e) => this.fail(job, e.code || 'generic', e.message));
            } else {
                const detail = errors.trim().split('\n').pop().replace(/^ERROR: (\[\w+\] \d+: )?/, '');
                this.fail(job, classify(errors), detail);
            }
            this.pump();
        });
    }

    onLine(job, line) {
        if (line.startsWith('[svu:meta] ')) {
            try {
                const meta = JSON.parse(line.slice(11));
                job.kind = 'video';
                job.title = job.title || cleanTitle(meta);
                job.uploader = meta.uploader || job.uploader;
                job.thumbnail = job.thumbnail || meta.thumbnail || null;
                job.height = meta.height || job.height;
                job.part = meta.n_entries > 1 ? { i: meta.playlist_index || 1, n: meta.n_entries } : null;
                this.emitJob(job, true);

                // Version 1 named files after the media id rather than the post id, so those
                // copies only become recognisable here, before any bytes are fetched.
                if (!job.force && !job.part && this.settings.get('skipDuplicates') && meta.id) {
                    const dir = this.settings.get('downloadDir');
                    const name = this.filesInDir(dir).find((n) => n.includes(`_${meta.id}.`) && !/\.(part|ytdl)$/.test(n));
                    if (name) {
                        job.existing = path.join(dir, name);
                        this.children.get(job.id)?.kill();
                    }
                }
            } catch { /* ignore malformed line */ }
        } else if (line.startsWith('[svu:progress] ')) {
            const [done, total, estimate, speed, eta] = line.slice(15).split(' ').map(num);
            const size = total || estimate;
            job.status = 'downloading';
            job.downloaded = done;
            job.total = size;
            job.speed = speed;
            job.eta = eta;
            const fraction = size ? Math.min(1, done / size) : 0;
            job.progress = job.part ? (job.part.i - 1 + fraction) / job.part.n : fraction;
            this.emitJob(job);
        } else if (line.startsWith('[svu:file] ')) {
            job.files.push(line.slice(11));
        }
    }

    async downloadPhotos(job, dir) {
        let images = (job.images || []).map(originalImage).filter(Boolean);
        try {
            const embed = await fetchEmbed(job.tweetId);
            job.uploader = job.uploader || embed.user?.name;
            job.title = job.title || cleanTitle({ description: embed.text });
            if (!images.length) {
                const urls = (embed.mediaDetails || []).filter((m) => m.type === 'photo').map((m) => m.media_url_https);
                images = urls.map(originalImage).filter(Boolean);
            }
        } catch { /* the embed is a fallback; the page's own images may be enough */ }

        if (!images.length) {
            const err = new Error('no media');
            err.code = 'noMedia';
            throw err;
        }

        job.kind = 'photo';
        job.status = 'downloading';
        job.thumbnail = job.thumbnail || images[0].url.replace('name=orig', 'name=small');
        job.files = [];
        const base = `${safeName(job.uploader || job.user)}_${job.tweetId}`;
        for (let i = 0; i < images.length; i++) {
            if (job.status === 'canceled') return;
            const res = await net.fetch(images[i].url);
            if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { code: 'network' });
            const file = path.join(dir, `${base}${images.length > 1 ? `_${i + 1}` : ''}.${images[i].ext}`);
            fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
            job.files.push(file);
            job.progress = (i + 1) / images.length;
            this.emitJob(job, true);
        }
        this.finish(job);
    }

    removePartials(job, dir) {
        for (const name of this.filesInDir(dir)) {
            if (name.includes(job.tweetId) && /\.(part|ytdl)$|\.part-Frag/.test(name)) {
                fs.rmSync(path.join(dir, name), { force: true });
            }
        }
    }

    finish(job) {
        job.status = 'done';
        job.progress = 1;
        job.finishedAt = Date.now();
        job.size = job.files.reduce((sum, f) => {
            try { return sum + fs.statSync(f).size; } catch { return sum; }
        }, 0);
        job.speed = job.eta = null;
        this.emitJob(job, true);
        this.emit('finished', this.view(job));
        this.save();
    }

    fail(job, code, detail = null) {
        job.status = 'failed';
        job.error = code;
        job.errorDetail = detail;
        job.finishedAt = Date.now();
        job.speed = job.eta = null;
        this.emitJob(job, true);
        this.emit('failed', this.view(job));
        this.save();
    }

    /** Progress lines arrive many times a second; pass at most ~5 per second per job to the UI. */
    emitJob(job, force = false) {
        const now = Date.now();
        if (!force && now - (this.lastEmit.get(job.id) || 0) < 200) return;
        this.lastEmit.set(job.id, now);
        this.emit('job', this.view(job));
    }

    save() {
        const items = [...this.jobs.values()]
            .filter((j) => !ACTIVE.has(j.status))
            .sort((a, b) => b.createdAt - a.createdAt)
            .slice(0, MAX_HISTORY)
            .map(({ images, ...rest }) => rest);
        this.history.set({ items });
    }
}

module.exports = { Downloader, classify, originalImage };
