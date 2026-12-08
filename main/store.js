const fs = require('fs');
const path = require('path');

/**
 * A small JSON document on disk. Writes are debounced and atomic
 * (write to a temp file, then rename) so a crash can't leave half a file.
 */
class JsonStore {
    constructor(file, defaults) {
        this.file = file;
        this.data = { ...defaults };
        try {
            const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
            if (raw && typeof raw === 'object') this.data = { ...defaults, ...raw };
        } catch { /* first run or unreadable: keep defaults */ }
        this.timer = null;
        this.dirty = false;
    }

    get(key) {
        return key === undefined ? this.data : this.data[key];
    }

    set(patch) {
        Object.assign(this.data, patch);
        this.dirty = true;
        this.scheduleSave();
        return this.data;
    }

    scheduleSave() {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.flush(), 250);
    }

    flush() {
        clearTimeout(this.timer);
        this.timer = null;
        if (!this.dirty) return;
        try {
            fs.mkdirSync(path.dirname(this.file), { recursive: true });
            const tmp = `${this.file}.tmp`;
            fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
            fs.renameSync(tmp, this.file);
            this.dirty = false;
        } catch (e) {
            console.error(`Could not save ${this.file}:`, e.message);
        }
    }
}

module.exports = { JsonStore };
