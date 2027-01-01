// src/core/folderLookup.js
// Fast local folder resolver so Glitch doesn't guess paths like "D:\Rohit" instead of "D:\Rohith".

const fs = require('fs');
const os = require('os');
const path = require('path');

function getKnownFolders(home = os.homedir()) {
    return {
        downloads: path.join(home, 'Downloads'),
        download: path.join(home, 'Downloads'),
        documents: path.join(home, 'Documents'),
        docs: path.join(home, 'Documents'),
        desktop: path.join(home, 'Desktop'),
        pictures: path.join(home, 'Pictures'),
        photos: path.join(home, 'Pictures'),
        videos: path.join(home, 'Videos'),
        music: path.join(home, 'Music'),
        home
    };
}

function getDefaultSearchRoots(home = os.homedir()) {
    const roots = [home, path.join(home, 'Documents'), path.join(home, 'Desktop'), path.join(home, 'Downloads')];
    for (const drive of ['C:\\', 'D:\\', 'E:\\', 'F:\\']) {
        if (fs.existsSync(drive)) roots.push(drive);
    }
    return roots;
}

function resolveFolder(query, { home = os.homedir(), searchRoots = null } = {}) {
    const raw = String(query || '').trim();
    if (!raw) return null;

    const lower = raw.toLowerCase();
    const known = getKnownFolders(home);
    if (known[lower] && fs.existsSync(known[lower])) {
        return known[lower];
    }

    // Direct absolute path check
    if (path.isAbsolute(raw) && fs.existsSync(raw)) {
        return path.resolve(raw);
    }

    // Exact or fuzzy (case-insensitive) 1-level scan across common drives & user folders
    const roots = searchRoots || getDefaultSearchRoots(home);
    let partialMatch = null;
    for (const root of roots) {
        let entries;
        try {
            entries = fs.readdirSync(root, { withFileTypes: true });
        } catch {
            continue;
        }
        for (const entry of entries) {
            if (!entry.isDirectory()) continue;
            const nameLower = entry.name.toLowerCase();
            if (nameLower === lower) {
                return path.join(root, entry.name);
            }
            if (!partialMatch && (nameLower.includes(lower) || (lower.length >= 4 && lower.includes(nameLower) && nameLower.length >= 4))) {
                partialMatch = path.join(root, entry.name);
            }
        }
    }

    return partialMatch;
}

module.exports = { resolveFolder, getKnownFolders, getDefaultSearchRoots };
