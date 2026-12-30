// Keeps the skit storage from growing without end. At start and then every few hours it removes what can always be made
// again and is no longer needed, and it warns in the log when the disk is getting full. It never removes a student's
// skit, version, take, picture, PowerPoint or newest video, unless its draft was deleted:
//   - drafts the student deleted: everything they saved (normally removed at once; this finishes any left over);
//   - video pieces (one per slide, joined into the MP4) older than ECS_SEGMENT_KEEP_DAYS (default 3): they only make a
//     remake faster, and are made again when needed;
//   - older videos of the same kind (your recordings / draft voices) for the same version, kept from before a newer one;
//   - work folders and upload files left behind by a crash (older than a day);
//   - Recording Space reference voices nobody has played for ECS_SPEECH_CACHE_DAYS (default 60) days.
// Disk alert: less than ECS_DISK_MIN_FREE_GB (default 5) GB or 10% free.
const fs = require('node:fs/promises');
const path = require('node:path');
const { purgeDeletedDrafts } = require('./draftPurge');

const DAY = 24 * 60 * 60 * 1000;
const number = (value, fallback) => { const n = Number(value); return Number.isFinite(n) && n > 0 ? n : fallback; };
const parse = value => { try { return typeof value === 'string' ? JSON.parse(value) : value; } catch { return null; } };

function createStorageCleanup({ db, root, env = process.env, log = console, clock = Date.now }) {
    const segmentDays = number(env.ECS_SEGMENT_KEEP_DAYS, 3), cacheDays = number(env.ECS_SPEECH_CACHE_DAYS, 60);
    const minFree = number(env.ECS_DISK_MIN_FREE_GB, 5) * 1024 ** 3;
    const cacheDir = path.resolve(env.ECS_SPEECH_CACHE || path.join(root, 'speech-cache'));
    const fileOf = key => path.join(root, path.basename(key));
    async function removeRows(rows) {
        let bytes = 0;
        for (const row of rows) {
            await db.execute('DELETE FROM cycle1_assets WHERE id = ?', [row.id]);
            if (row.storage_key) bytes += await removeFile(fileOf(row.storage_key));
        }
        return bytes;
    }
    async function removeFile(file) {
        try { const { size } = await fs.stat(file); await fs.rm(file, { recursive: true, force: true }); return size; } catch { return 0; }
    }
    async function sweep() {
        const report = { drafts: 0, segments: 0, videos: 0, leftovers: 0, cache: 0, bytes: 0 };
        const deleted = await purgeDeletedDrafts(db, root, log);
        report.drafts = deleted.drafts;
        // Video pieces of drafts that are not busy right now (a busy one may be joining them this very moment).
        const [segments] = await db.query(`SELECT a.id, a.storage_key FROM cycle1_assets a JOIN cycle1_projects p ON p.id = a.project_id
            WHERE a.kind = 'segment' AND a.created_at < UTC_TIMESTAMP() - INTERVAL ? DAY AND (p.busy_token IS NULL OR p.busy_until <= UTC_TIMESTAMP())`, [segmentDays]);
        report.bytes += await removeRows(segments); report.segments = segments.length;
        // Older videos of the same kind for the same version: the newest ready one stays.
        const [videos] = await db.query("SELECT id, project_id, version, storage_key, metadata, status FROM cycle1_assets WHERE kind = 'mp4' ORDER BY created_at DESC, id DESC");
        const newest = new Set(), older = [];
        for (const video of videos) {
            const key = `${video.project_id}:${video.version}:${parse(video.metadata)?.voices || ''}`;
            if (video.status === 'generating') continue;
            if (video.status === 'ready' && !newest.has(key)) { newest.add(key); continue; }
            older.push(video);
        }
        report.bytes += await removeRows(older); report.videos = older.length;
        // Work folders and half-written uploads from a crash.
        for (const name of await fs.readdir(root).catch(() => [])) {
            if (!/^(video-|upload-|tmp-)/.test(name)) continue;
            const file = path.join(root, name), stat = await fs.stat(file).catch(() => null);
            if (stat && clock() - stat.mtimeMs > DAY) { report.bytes += await removeFile(file); report.leftovers++; }
        }
        // Reference voices nobody has played for a long time (playing one again touches it, see speechActs.js).
        for (const name of await fs.readdir(cacheDir).catch(() => [])) {
            const file = path.join(cacheDir, name), stat = await fs.stat(file).catch(() => null);
            if (stat?.isFile() && clock() - stat.mtimeMs > cacheDays * DAY) { report.bytes += await removeFile(file); report.cache++; }
        }
        return report;
    }
    async function disk() {
        const stat = await fs.statfs(root);
        const total = stat.blocks * stat.bsize, free = stat.bavail * stat.bsize;
        return { total, free, low: free < minFree || free < total * 0.1 };
    }
    async function run() {
        try {
            const report = await sweep();
            if (report.bytes || report.drafts) log.log(`Storage cleanup: removed ${report.drafts} deleted draft(s), ${report.segments} video piece(s), ${report.videos} older video(s), ${report.leftovers} leftover(s), ${report.cache} unused reference voice(s): ${(report.bytes / 1024 ** 2).toFixed(1)} MB.`);
            const space = await disk();
            if (space.low) log.warn(`DISK SPACE LOW for the skit storage (${root}): ${(space.free / 1024 ** 3).toFixed(1)} GB free of ${(space.total / 1024 ** 3).toFixed(1)} GB. Add space or remove old courses.`);
            return { ...report, ...space };
        } catch (error) { log.error('Storage cleanup:', error.code || error.message); return null; }
    }
    let timer = null;
    // The first run waits a minute after start (the tables are made by then), then every ECS_CLEANUP_HOURS (default 6).
    function start() {
        const every = number(env.ECS_CLEANUP_HOURS, 6) * 60 * 60 * 1000;
        timer = setTimeout(function again() { run().finally(() => { timer = setTimeout(again, every); timer.unref?.(); }); }, 60000);
        timer.unref?.();
    }
    const stop = () => clearTimeout(timer);
    return { run, sweep, disk, start, stop };
}

module.exports = { createStorageCleanup };
