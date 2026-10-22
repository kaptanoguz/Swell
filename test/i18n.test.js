const test = require('node:test');
const assert = require('node:assert/strict');
const I18N = require('../src/shared/i18n');

const { strings } = I18N;
const others = Object.keys(strings).filter((lang) => lang !== 'en');
const placeholders = (s) => new Set(s.match(/\{\w+\}/g) || []);

test('every listed language has a string table, and vice versa', () => {
    assert.deepEqual(I18N.languages.map((l) => l.code).sort(), Object.keys(strings).sort());
});

for (const lang of others) {
    test(`${lang} defines exactly the same keys as en`, () => {
        const en = Object.keys(strings.en);
        const keys = Object.keys(strings[lang]);
        assert.deepEqual(en.filter((k) => !(k in strings[lang])), [], `missing in ${lang}`);
        assert.deepEqual(keys.filter((k) => !(k in strings.en)), [], `not in en`);
    });

    test(`${lang} keeps every placeholder used in en`, () => {
        const missing = [];
        for (const [key, value] of Object.entries(strings.en)) {
            const translated = strings[lang][key];
            if (typeof translated !== 'string') continue; // reported by the key test
            for (const p of placeholders(value)) if (!translated.includes(p)) missing.push(`${key}: ${p}`);
        }
        assert.deepEqual(missing, []);
    });
}

test('every string is a non-empty string', () => {
    for (const [lang, table] of Object.entries(strings)) {
        for (const [key, value] of Object.entries(table)) {
            assert.ok(typeof value === 'string' && value.trim(), `${lang}.${key}`);
        }
    }
});

test('translator fills placeholders and falls back to English, then to the key', () => {
    const t = I18N.translator('en');
    assert.equal(t('bulkFound', { n: 3 }), '3 found');
    assert.equal(I18N.translator('xx')('download'), 'Download');
    assert.equal(t('noSuchKey'), 'noSuchKey');
});

test('resolve picks the setting, then the system locale, then English', () => {
    assert.equal(I18N.resolve('de', 'tr-TR'), 'de');
    assert.equal(I18N.resolve('system', 'tr-TR'), 'tr');
    assert.equal(I18N.resolve(undefined, 'zh-CN'), 'zh');
    assert.equal(I18N.resolve('system', 'fr-FR'), 'en');
    assert.equal(I18N.resolve('xx', undefined), 'en');
});
