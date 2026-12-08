const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

// downloader.js only needs electron's `net` when it actually downloads, so a stub lets the
// pure helpers load under plain Node without the Electron binary.
const load = Module._load;
Module._load = function (request, ...rest) {
    return request === 'electron' ? { net: {} } : load.call(this, request, ...rest);
};
const { classify, originalImage, hasTweetIdInName } = require('../main/downloader');
Module._load = load;

test('classify: sign-in and restricted posts', () => {
    for (const stderr of [
        'ERROR: [twitter] 1234567890: NSFW tweet requires authentication. Use --cookies, --cookies-from-browser, --username and --password',
        'ERROR: [twitter] 1234567890: You need to log in to view this post',
        'ERROR: [twitter] 1234567890: Sign in to see this content',
        'ERROR: [twitter] 1234567890: This post is age-restricted',
        'ERROR: [twitter] 1234567890: This account is protected',
        'ERROR: Unable to download JSON metadata: HTTP Error 401: Unauthorized',
        'ERROR: Unable to download JSON metadata: HTTP Error 403: Forbidden',
    ]) {
        assert.equal(classify(stderr), 'login', stderr);
    }
});

test('classify: deleted or missing posts', () => {
    for (const stderr of [
        'ERROR: Unable to download JSON metadata: HTTP Error 404: Not Found',
        'ERROR: [twitter] 1234567890: Requested tweet is unavailable',
        'ERROR: [twitter] 1234567890: Twitter API says: User has been suspended',
        'ERROR: [twitter] 1234567890: This post was deleted by the author',
        'ERROR: [twitter] 1234567890: This page does not exist',
        'ERROR: [twitter] 1234567890: The account no longer exists',
    ]) {
        assert.equal(classify(stderr), 'unavailable', stderr);
    }
});

test('classify: network problems', () => {
    for (const stderr of [
        'ERROR: Unable to download webpage: The read operation timed out',
        'ERROR: Unable to download webpage: <urlopen error [Errno -3] Temporary failure in name resolution>',
        'ERROR: Unable to download webpage: <urlopen error [Errno 11001] getaddrinfo failed>',
        'ERROR: Unable to download webpage: [Errno 104] Connection reset by peer',
        'ERROR: Unable to download webpage: [Errno 101] Network is unreachable',
        'ERROR: Unable to download webpage: <urlopen error [SSL: CERTIFICATE_VERIFY_FAILED] certificate verify failed>',
        'ERROR: Unable to download webpage: EOF occurred in violation of protocol (_ssl.c:2427)',
        "ERROR: Could not resolve host 'x.com'",
    ]) {
        assert.equal(classify(stderr), 'network', stderr);
    }
});

test('classify: anything else is generic', () => {
    for (const stderr of [
        'ERROR: Unsupported URL: https://example.com/',
        'ERROR: Unable to download webpage: HTTP Error 500: Internal Server Error',
        'ERROR: Postprocessing: Conversion failed!',
        '',
    ]) {
        assert.equal(classify(stderr), 'generic', stderr);
    }
});

test('classify: sign-in wins over the other classes', () => {
    assert.equal(classify('ERROR: HTTP Error 403: Forbidden (connection closed)'), 'login');
    assert.equal(classify('ERROR: tweet unavailable: requires authentication'), 'login');
    assert.equal(classify('ERROR: HTTP Error 404: Not Found after connection retry'), 'unavailable');
});

const orig = (id, format) => `https://pbs.twimg.com/media/${id}?format=${format}&name=orig`;

test('originalImage: extension in the path', () => {
    assert.deepEqual(originalImage('https://pbs.twimg.com/media/GaBc_12-xYz.jpg'), { url: orig('GaBc_12-xYz', 'jpg'), ext: 'jpg' });
    assert.deepEqual(originalImage('https://pbs.twimg.com/media/GaBc.png'), { url: orig('GaBc', 'png'), ext: 'png' });
    assert.deepEqual(originalImage('https://pbs.twimg.com/media/GaBc.webp'), { url: orig('GaBc', 'webp'), ext: 'webp' });
    assert.deepEqual(originalImage('https://pbs.twimg.com/media/GaBc.JPG'), { url: orig('GaBc', 'JPG'), ext: 'JPG' });
});

test('originalImage: .jpeg is saved as .jpg', () => {
    assert.deepEqual(originalImage('https://pbs.twimg.com/media/GaBc.jpeg'), { url: orig('GaBc', 'jpeg'), ext: 'jpg' });
    assert.deepEqual(originalImage('https://pbs.twimg.com/media/GaBc?format=jpeg&name=small'), { url: orig('GaBc', 'jpeg'), ext: 'jpg' });
});

test('originalImage: format and size in the query string', () => {
    for (const name of ['small', 'medium', 'large', '900x900', '4096x4096', 'thumb', 'orig']) {
        assert.deepEqual(originalImage(`https://pbs.twimg.com/media/GaBc?format=jpg&name=${name}`), { url: orig('GaBc', 'jpg'), ext: 'jpg' }, name);
    }
    assert.deepEqual(originalImage('https://pbs.twimg.com/media/GaBc?name=small&format=png'), { url: orig('GaBc', 'png'), ext: 'png' });
});

test('originalImage: the query format wins over the path extension', () => {
    assert.deepEqual(originalImage('https://pbs.twimg.com/media/GaBc.jpg?format=png&name=small'), { url: orig('GaBc', 'png'), ext: 'png' });
    assert.deepEqual(originalImage('https://pbs.twimg.com/media/GaBc.webp?name=900x900'), { url: orig('GaBc', 'webp'), ext: 'webp' });
});

test('originalImage: no format at all defaults to jpg', () => {
    assert.deepEqual(originalImage('https://pbs.twimg.com/media/GaBc'), { url: orig('GaBc', 'jpg'), ext: 'jpg' });
    assert.deepEqual(originalImage('https://pbs.twimg.com/media/GaBc?name=small'), { url: orig('GaBc', 'jpg'), ext: 'jpg' });
});

test('originalImage: other query parameters are dropped', () => {
    assert.deepEqual(originalImage('https://pbs.twimg.com/media/GaBc?format=jpg&name=small&tag=12&s=20'), { url: orig('GaBc', 'jpg'), ext: 'jpg' });
});

test('originalImage: invalid input', () => {
    for (const src of ['', 'not a url', '/media/GaBc.jpg', null, undefined]) {
        assert.equal(originalImage(src), null, String(src));
    }
});

test('hasTweetIdInName: matches exact token and numbered parts, ignores longer IDs and partials', () => {
    assert.equal(hasTweetIdInName('jack_123456.mp4', '123456'), true);
    assert.equal(hasTweetIdInName('jack_123456_1.jpg', '123456'), true);
    assert.equal(hasTweetIdInName('jack_123456_12.png', '123456'), true);

    assert.equal(hasTweetIdInName('jack_123456789.mp4', '123456'), false);
    assert.equal(hasTweetIdInName('jack_123456789_1.jpg', '123456'), false);
    assert.equal(hasTweetIdInName('jack_9123456.mp4', '123456'), false);

    assert.equal(hasTweetIdInName('jack_123456.mp4.part', '123456'), false);
    assert.equal(hasTweetIdInName('jack_123456.mp4.ytdl', '123456'), false);
    assert.equal(hasTweetIdInName('jack_123456.mp4.part-Frag1', '123456'), false);
    assert.equal(hasTweetIdInName('', '123456'), false);
    assert.equal(hasTweetIdInName('jack_123456.mp4', ''), false);
});
