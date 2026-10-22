const test = require('node:test');
const assert = require('node:assert/strict');
const { parsePost, findPosts } = require('../src/shared/links');

const ID = '1234567890123456789';

test('x.com and twitter.com post links', () => {
    for (const url of [
        `https://x.com/jack/status/${ID}`,
        `https://twitter.com/jack/status/${ID}`,
        `https://www.x.com/jack/status/${ID}`,
        `https://www.twitter.com/jack/status/${ID}`,
        `http://x.com/jack/status/${ID}`,
    ]) {
        assert.deepEqual(parsePost(url), { id: ID, user: 'jack', url: `https://x.com/jack/status/${ID}` }, url);
    }
});

test('mobile links', () => {
    for (const url of [`https://mobile.twitter.com/jack/status/${ID}`, `https://m.twitter.com/jack/status/${ID}`, `https://mobile.x.com/jack/status/${ID}`]) {
        assert.equal(parsePost(url)?.url, `https://x.com/jack/status/${ID}`, url);
    }
});

test('fxtwitter, vxtwitter and fixupx links', () => {
    for (const host of ['fxtwitter.com', 'vxtwitter.com', 'fixupx.com', 'fixvx.com']) {
        assert.deepEqual(parsePost(`https://${host}/jack/status/${ID}`), { id: ID, user: 'jack', url: `https://x.com/jack/status/${ID}` }, host);
    }
});

test('/i/web/status/ and /i/status/ links have no user', () => {
    assert.deepEqual(parsePost(`https://x.com/i/web/status/${ID}`), { id: ID, user: 'i', url: `https://x.com/i/status/${ID}` });
    assert.deepEqual(parsePost(`https://twitter.com/i/status/${ID}`), { id: ID, user: 'i', url: `https://x.com/i/status/${ID}` });
});

test('old #! and /statuses/ forms', () => {
    assert.equal(parsePost(`https://twitter.com/#!/jack/status/${ID}`)?.id, ID);
    assert.equal(parsePost(`https://twitter.com/jack/statuses/${ID}`)?.id, ID);
});

test('media suffixes and query strings are dropped', () => {
    for (const suffix of ['/photo/1', '/photo/4', '/video/1', '/analytics', '?s=20', '?s=46&t=AbC-dEf_123', '/photo/1?s=20', '#m']) {
        assert.deepEqual(parsePost(`https://x.com/jack/status/${ID}${suffix}`), { id: ID, user: 'jack', url: `https://x.com/jack/status/${ID}` }, suffix);
    }
});

test('user name keeps its case, host is case-insensitive', () => {
    assert.deepEqual(parsePost(`HTTPS://X.COM/Jack_Dorsey/status/${ID}`), { id: ID, user: 'Jack_Dorsey', url: `https://x.com/Jack_Dorsey/status/${ID}` });
});

test('links inside text', () => {
    assert.equal(parsePost(`look at this (https://x.com/jack/status/${ID}) wow`)?.id, ID);
    assert.equal(parsePost(`first https://x.com/a/status/111111 then https://x.com/b/status/222222`)?.id, '111111');
});

test('non-post links and junk are rejected', () => {
    for (const text of [
        'https://x.com/jack',
        'https://x.com/home',
        'https://x.com/jack/likes',
        'https://x.com/search?q=status',
        'https://x.com/jack/status/',
        'https://x.com/jack/status/1234', // too short to be a post id
        'https://t.co/AbCdEf',
        `https://example.com/jack/status/${ID}`,
        `https://notx.com/jack/status/${ID}`,
        `https://youtube.com/watch?v=${ID}`,
        `x.com/jack/status/${ID}`, // no scheme
        '',
    ]) {
        assert.equal(parsePost(text), null, text);
        assert.deepEqual(findPosts(text), [], text);
    }
    assert.equal(parsePost(null), null);
    assert.equal(parsePost(undefined), null);
    assert.equal(parsePost(42), null);
    assert.deepEqual(findPosts(null), []);
});

test('findPosts returns every distinct post in order', () => {
    const text = [
        'https://x.com/a/status/111111',
        'https://twitter.com/b/status/222222/photo/1',
        'https://x.com/a/status/111111?s=20', // same post again
        'https://x.com/home',
        'https://fxtwitter.com/c/status/333333',
        'https://mobile.twitter.com/a/status/111111', // and again
    ].join('\n');
    assert.deepEqual(findPosts(text), [
        { id: '111111', user: 'a', url: 'https://x.com/a/status/111111' },
        { id: '222222', user: 'b', url: 'https://x.com/b/status/222222' },
        { id: '333333', user: 'c', url: 'https://x.com/c/status/333333' },
    ]);
});

test('findPosts treats the same id under different users as one post', () => {
    assert.deepEqual(findPosts(`https://x.com/a/status/${ID} https://x.com/i/web/status/${ID}`).map((p) => p.user), ['a']);
});

test('findPosts handles links separated by spaces and commas only', () => {
    assert.deepEqual(findPosts('https://x.com/a/status/111111,https://x.com/b/status/222222 https://x.com/c/status/333333').map((p) => p.id), ['111111', '222222', '333333']);
});
