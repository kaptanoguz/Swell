/**
 * Line icons in the spirit of SF Symbols (regular weight).
 * Each is drawn on a 24×24 grid and inherits `currentColor`.
 */
(function (root) {
    const stroke = (d) => `<path d="${d}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>`;
    const svg = (body, size = 18) => `<svg class="icon" viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true">${body}</svg>`;

    const paths = {
        compass: stroke('M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18Z') + stroke('M15.6 8.4 13.4 13.4 8.4 15.6 10.6 10.6Z') ,
        downloads: stroke('M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18Z') + stroke('M12 7.75v8M8.75 12.75 12 16l3.25-3.25'),
        gear: stroke('M18.99 10.26L21.17 10.47L21.17 13.53L18.99 13.74L18.17 15.71L19.57 17.41L17.41 19.57L15.71 18.17L13.74 18.99L13.53 21.17L10.47 21.17L10.26 18.99L8.29 18.17L6.59 19.57L4.43 17.41L5.83 15.71L5.01 13.74L2.83 13.53L2.83 10.47L5.01 10.26L5.83 8.29L4.43 6.59L6.59 4.43L8.29 5.83L10.26 5.01L10.47 2.83L13.53 2.83L13.74 5.01L15.71 5.83L17.41 4.43L19.57 6.59L18.17 8.29Z') + stroke('M12 9a3 3 0 1 1 0 6 3 3 0 0 1 0-6Z'),
        plus: stroke('M12 5.5v13M5.5 12h13'),
        minus: stroke('M5.5 12h13'),
        checkmark: stroke('M5.5 12.5l4.25 4.25L18.5 8'),
        chevronLeft: stroke('M14.5 5.5 8 12l6.5 6.5'),
        chevronRight: stroke('M9.5 5.5 16 12l-6.5 6.5'),
        reload: stroke('M18.5 12a6.5 6.5 0 1 1-1.9-4.6') + stroke('M17.25 3.75v4h-4'),
        retry: stroke('M5.5 12a6.5 6.5 0 1 0 1.9-4.6') + stroke('M6.75 3.75v4h4'),
        link: stroke('M10.3 13.7a3.6 3.6 0 0 0 5.1 0l3.1-3.1a3.6 3.6 0 0 0-5.1-5.1l-1.3 1.3') + stroke('M13.7 10.3a3.6 3.6 0 0 0-5.1 0l-3.1 3.1a3.6 3.6 0 0 0 5.1 5.1l1.3-1.3'),
        magnifier: stroke('M10.5 4.5a6 6 0 1 1 0 12 6 6 0 0 1 0-12Z') + stroke('M15 15l4.5 4.5'),
        xmark: stroke('M7 7l10 10M17 7 7 17'),
        folder: stroke('M3.75 7.25a1.75 1.75 0 0 1 1.75-1.75h3.9l2 2.1h7.1a1.75 1.75 0 0 1 1.75 1.75v8.15a1.75 1.75 0 0 1-1.75 1.75h-13a1.75 1.75 0 0 1-1.75-1.75Z'),
        arrowDown: stroke('M12 4v11.5M7.25 10.75 12 15.5l4.75-4.75M5 19.75h14'),
        stack: stroke('M6.75 9.25h10.5a1.75 1.75 0 0 1 1.75 1.75v6.75a1.75 1.75 0 0 1-1.75 1.75H6.75A1.75 1.75 0 0 1 5 17.75V11a1.75 1.75 0 0 1 1.75-1.75Z') + stroke('M7 6.5h10M8.75 3.75h6.5'),
        person: stroke('M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18Z') + stroke('M12 7.25a3 3 0 1 1 0 6 3 3 0 0 1 0-6Z') + stroke('M6.4 18.1c1.2-1.8 3.2-2.85 5.6-2.85s4.4 1.05 5.6 2.85'),
        clipboard: stroke('M9.25 4.25h5.5v2.5h-5.5Z') + stroke('M15.25 5.5h1.5a1.75 1.75 0 0 1 1.75 1.75v11.5a1.75 1.75 0 0 1-1.75 1.75h-9.5a1.75 1.75 0 0 1-1.75-1.75V7.25A1.75 1.75 0 0 1 7.25 5.5h1.5'),
        film: stroke('M5.75 4.5h12.5a1.75 1.75 0 0 1 1.75 1.75v11.5a1.75 1.75 0 0 1-1.75 1.75H5.75A1.75 1.75 0 0 1 4 17.75V6.25A1.75 1.75 0 0 1 5.75 4.5Z') + stroke('M8 4.5v15M16 4.5v15M4 9h4M4 15h4M16 9h4M16 15h4'),
        photo: stroke('M5.75 4.5h12.5a1.75 1.75 0 0 1 1.75 1.75v11.5a1.75 1.75 0 0 1-1.75 1.75H5.75A1.75 1.75 0 0 1 4 17.75V6.25A1.75 1.75 0 0 1 5.75 4.5Z') + stroke('M4.5 16.5l4.25-4.25 3.5 3.5 2.5-2.5 4.75 4.75') + stroke('M15.25 8a1.25 1.25 0 1 1 0 2.5 1.25 1.25 0 0 1 0-2.5Z'),
        warning: stroke('M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18Z') + stroke('M12 7.75v5') + '<circle cx="12" cy="16.1" r="1.05" fill="currentColor"/>',
        stop: '<rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor"/>',
        playFill: '<path d="M8 5.6v12.8a1.1 1.1 0 0 0 1.66.95l10.4-6.4a1.1 1.1 0 0 0 0-1.9L9.66 4.65A1.1 1.1 0 0 0 8 5.6Z" fill="currentColor"/>',
        pauseFill: '<rect x="6.5" y="5" width="4" height="14" rx="1.2" fill="currentColor"/><rect x="13.5" y="5" width="4" height="14" rx="1.2" fill="currentColor"/>',
        speaker: '<path d="M4 9.5h3l4.3-3.6a.6.6 0 0 1 1 .46v11.28a.6.6 0 0 1-1 .46L7 14.5H4a1 1 0 0 1-1-1v-3a1 1 0 0 1 1-1Z" fill="currentColor"/>' + stroke('M15.5 9.2a4 4 0 0 1 0 5.6M18 6.8a7.4 7.4 0 0 1 0 10.4'),
        speakerMute: '<path d="M4 9.5h3l4.3-3.6a.6.6 0 0 1 1 .46v11.28a.6.6 0 0 1-1 .46L7 14.5H4a1 1 0 0 1-1-1v-3a1 1 0 0 1 1-1Z" fill="currentColor"/>' + stroke('M16 9.5l5 5M21 9.5l-5 5'),
        expand: stroke('M14 4.5h5.5V10M10 19.5H4.5V14M19.5 4.5l-6 6M4.5 19.5l6-6'),
        collapse: stroke('M19.5 10H14V4.5M4.5 14H10v5.5M14 10l6-6M10 14l-6 6'),
        external: stroke('M10.5 5H6.75A1.75 1.75 0 0 0 5 6.75v10.5A1.75 1.75 0 0 0 6.75 19h10.5A1.75 1.75 0 0 0 19 17.25V13.5') + stroke('M13.5 4.75h5.75v5.75M19 5 11 13'),
        info: stroke('M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18Z') + stroke('M12 11v5.25') + '<circle cx="12" cy="7.9" r="1.05" fill="currentColor"/>',
    };

    const api = { svg: (name, size) => svg(paths[name] || '', size), names: Object.keys(paths) };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.Icons = api;
})(typeof window !== 'undefined' ? window : globalThis);
