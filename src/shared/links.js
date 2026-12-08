/**
 * Recognises links to X posts in free text.
 * Shared by the main process (require) and the windows (<script>).
 */
(function (root) {
    const HOSTS = '(?:www\\.|mobile\\.|m\\.)?(?:x|twitter|fxtwitter|vxtwitter|fixupx|fixvx)\\.com';
    const STATUS = `https?://${HOSTS}/(?:#!/)?(?:i/web|i|[A-Za-z0-9_]{1,15})/status(?:es)?/(\\d{5,25})`;
    const STATUS_RE = new RegExp(STATUS, 'i');
    const STATUS_ALL_RE = new RegExp(STATUS, 'gi');
    const USER_RE = new RegExp(`${HOSTS}/(?:#!/)?([A-Za-z0-9_]{1,15})/status`, 'i');

    function userFrom(url) {
        const m = url.match(USER_RE);
        return m && m[1].toLowerCase() !== 'i' ? m[1] : 'i';
    }

    /** Returns { id, user, url } for the first post link in `text`, or null. */
    function parsePost(text) {
        if (typeof text !== 'string') return null;
        const m = text.match(STATUS_RE);
        if (!m) return null;
        const user = userFrom(m[0]);
        return { id: m[1], user, url: `https://x.com/${user}/status/${m[1]}` };
    }

    /** Every distinct post link in `text`, in order of appearance. */
    function findPosts(text) {
        if (typeof text !== 'string') return [];
        const seen = new Set();
        const out = [];
        STATUS_ALL_RE.lastIndex = 0;
        for (const m of text.matchAll(STATUS_ALL_RE)) {
            if (seen.has(m[1])) continue;
            seen.add(m[1]);
            const user = userFrom(m[0]);
            out.push({ id: m[1], user, url: `https://x.com/${user}/status/${m[1]}` });
        }
        return out;
    }

    const api = { parsePost, findPosts };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.Links = api;
})(typeof window !== 'undefined' ? window : globalThis);
