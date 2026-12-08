const { contextBridge, ipcRenderer } = require('electron');

const INVOKE = new Set([
    'app:bootstrap', 'window:control', 'lock:unlock', 'lock:set',
    'settings:set', 'settings:open', 'settings:choose-folder',
    'accounts:switch', 'accounts:new', 'accounts:profile', 'accounts:remove', 'accounts:import',
    'jobs:enqueue', 'jobs:cancel', 'jobs:retry', 'jobs:remove', 'jobs:clear',
    'file:open', 'file:reveal', 'folder:open', 'clipboard:write',
    'engine:update',
]);

const EVENTS = new Set([
    'window:state', 'settings:changed', 'settings:tab', 'accounts:changed', 'engine:status',
    'jobs:job', 'jobs:removed', 'jobs:reset', 'clipboard:offer', 'enqueue:result', 'menu:command',
]);

contextBridge.exposeInMainWorld('swell', {
    platform: process.platform,
    invoke(channel, ...args) {
        if (!INVOKE.has(channel)) throw new Error(`Unknown channel ${channel}`);
        return ipcRenderer.invoke(channel, ...args);
    },
    on(channel, callback) {
        if (!EVENTS.has(channel)) throw new Error(`Unknown event ${channel}`);
        const listener = (_event, payload) => callback(payload);
        ipcRenderer.on(channel, listener);
        return () => ipcRenderer.removeListener(channel, listener);
    },
});
