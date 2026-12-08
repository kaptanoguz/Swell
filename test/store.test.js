const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { JsonStore } = require('../main/store');

test('JsonStore loads defaults, skips clean flush, and atomically writes dirty updates', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swell-store-'));
    try {
        const file = path.join(dir, 'nested', 'settings.json');
        const store = new JsonStore(file, { quality: 'best', concurrent: 3 });
        assert.deepEqual(store.get(), { quality: 'best', concurrent: 3 });

        // Clean store should not write on flush
        store.flush();
        assert.equal(fs.existsSync(file), false);

        // Dirty store flushes atomically and clears dirty flag
        store.set({ quality: '1080' });
        store.flush();
        assert.equal(fs.existsSync(file), true);
        assert.equal(fs.existsSync(`${file}.tmp`), false);
        assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { quality: '1080', concurrent: 3 });

        // Subsequent flush without changes skips disk write
        const statBefore = fs.statSync(file).mtimeMs;
        fs.writeFileSync(file, JSON.stringify({ quality: 'marker', concurrent: 3 }));
        store.flush();
        assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).quality, 'marker');
        assert.ok(statBefore >= 0);

        // Reload merges existing file with new defaults
        const reloaded = new JsonStore(file, { quality: 'best', concurrent: 3, theme: 'system' });
        assert.deepEqual(reloaded.get(), { quality: 'marker', concurrent: 3, theme: 'system' });
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
