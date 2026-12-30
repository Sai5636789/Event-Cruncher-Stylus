// The storage cleanup against a throwaway MySQL database and a temporary storage folder: what can be made again goes,
// nothing a student needs is touched, and the disk check reports the free space.
// Run with:  ECS_INTEGRATION=1 node --test storageCleanup.integration.test.js
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const mysql = require('mysql2/promise');
const { installCycle1 } = require('./cycle1');
const { createStorageCleanup } = require('./storageCleanup');

const enabled = process.env.ECS_INTEGRATION === '1';
const DB = `ecsdb_clean_${process.pid}`;
const conn = { host: process.env.MYSQL_HOST || '127.0.0.1', user: process.env.MYSQL_USER || 'root', password: process.env.MYSQL_PASSWORD || 'mysql' };
let admin, db, server, storage, user;

before(async () => {
    if (!enabled) return;
    admin = await mysql.createConnection(conn);
    await admin.query(`CREATE DATABASE ${DB}`);
    db = mysql.createPool({ ...conn, database: DB, connectionLimit: 5 });
    await db.query('CREATE TABLE workspaces (id INT AUTO_INCREMENT PRIMARY KEY, token_hash CHAR(64) NOT NULL UNIQUE)');
    user = (await db.query("INSERT INTO workspaces (token_hash) VALUES (REPEAT('a', 64))"))[0].insertId;
    storage = fs.mkdtempSync(path.join(os.tmpdir(), 'ecs-clean-'));
    const app = express(); app.use(express.json());
    installCycle1(app, db, (req, res, next) => { req.workspaceUser = user; next(); }, async () => ({ settings: { criteria: {}, vocabulary: [] }, revision: 1 }), null,
        { env: {}, imageEngine: null, storageRoot: storage, assignmentFor: async () => ({ settings: {} }), engine: async () => { throw new Error('not used'); } });
    server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    await fetch(`http://127.0.0.1:${server.address().port}/api/cycle1/current`, { headers: { 'X-ECS-Recording-Context': randomUUID() } });   // creates the tables
});
after(async () => {
    if (!enabled) return;
    server?.close(); await db?.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${DB}`); await admin?.end();
    fs.rmSync(storage, { recursive: true, force: true });
});

async function project(busy = false) {
    const id = randomUUID();
    await db.execute(`INSERT INTO cycle1_projects (id, workspace_id, title, current_version, busy_token, busy_until) VALUES (?, ?, ?, 1, ?, ${busy ? 'UTC_TIMESTAMP() + INTERVAL 10 MINUTE' : 'NULL'})`,
        [id, user, 'T', busy ? randomUUID() : null]);
    return id;
}
async function asset(projectId, kind, { daysOld = 0, voices, status = 'ready', version = 1 } = {}) {
    const id = randomUUID(), key = `${id}.${kind === 'audio' ? 'wav' : kind === 'slide' ? 'jpg' : 'mp4'}`;
    fs.writeFileSync(path.join(storage, key), Buffer.alloc(1000));
    await db.execute(`INSERT INTO cycle1_assets (id, project_id, version, kind, source_hash, provider, status, storage_key, metadata, created_at)
        VALUES (?, ?, ?, ?, ?, 'backend', ?, ?, ?, UTC_TIMESTAMP() - INTERVAL ? DAY)`, [id, projectId, version, kind, randomUUID().replace(/-/g, '').padEnd(64, '0'), status, key, JSON.stringify(voices ? { voices } : {}), daysOld]);
    return { id, file: path.join(storage, key) };
}
const exists = async id => (await db.execute('SELECT 1 FROM cycle1_assets WHERE id = ?', [id]))[0].length === 1;

test('old video pieces, older videos of the same kind, crash leftovers and unplayed reference voices go; everything a student needs stays', { skip: !enabled }, async () => {
    const p = await project(), busy = await project(true);
    const oldPiece = await asset(p, 'segment', { daysOld: 5 }), newPiece = await asset(p, 'segment', { daysOld: 1 }), busyPiece = await asset(busy, 'segment', { daysOld: 5 });
    const olderMine = await asset(p, 'mp4', { daysOld: 2, voices: 'mine' }), newestMine = await asset(p, 'mp4', { daysOld: 1, voices: 'mine' });
    const draft = await asset(p, 'mp4', { daysOld: 3, voices: 'draft' }), otherVersion = await asset(p, 'mp4', { daysOld: 4, voices: 'mine', version: 0 });
    const slide = await asset(p, 'slide', { daysOld: 30 }), voice = await asset(p, 'audio', { daysOld: 30 });
    const leftover = path.join(storage, 'video-abc'); fs.mkdirSync(leftover); fs.writeFileSync(path.join(leftover, 'x.mp4'), 'x');
    const fresh = path.join(storage, 'upload-new'); fs.writeFileSync(fresh, 'x');
    const old = new Date(Date.now() - 3 * 86400000); fs.utimesSync(leftover, old, old);
    const cache = path.join(storage, 'speech-cache'); fs.mkdirSync(cache);
    fs.writeFileSync(path.join(cache, 'unplayed.wav'), 'x'); fs.writeFileSync(path.join(cache, 'played.wav'), 'x');
    const longAgo = new Date(Date.now() - 90 * 86400000); fs.utimesSync(path.join(cache, 'unplayed.wav'), longAgo, longAgo);
    fs.writeFileSync(path.join(storage, '.dev-session-secret'), 'a'.repeat(64));

    const cleanup = createStorageCleanup({ db, root: storage, env: {}, log: { log() {}, warn() {}, error() {} } });
    const report = await cleanup.run();
    assert.deepEqual({ segments: report.segments, videos: report.videos, leftovers: report.leftovers, cache: report.cache }, { segments: 1, videos: 1, leftovers: 1, cache: 1 });
    assert.ok(report.bytes >= 2000);
    assert.equal(await exists(oldPiece.id), false); assert.equal(fs.existsSync(oldPiece.file), false);
    assert.equal(await exists(olderMine.id), false); assert.equal(fs.existsSync(olderMine.file), false);
    for (const kept of [newPiece, busyPiece, newestMine, draft, otherVersion, slide, voice]) {
        assert.equal(await exists(kept.id), true); assert.equal(fs.existsSync(kept.file), true);
    }
    assert.equal(fs.existsSync(leftover), false); assert.equal(fs.existsSync(fresh), true, 'a fresh upload is not a leftover');
    assert.equal(fs.existsSync(path.join(cache, 'unplayed.wav')), false); assert.equal(fs.existsSync(path.join(cache, 'played.wav')), true);
    assert.equal(fs.existsSync(path.join(storage, '.dev-session-secret')), true);
    assert.ok(report.total > 0 && report.free > 0 && typeof report.low === 'boolean');
    assert.deepEqual(await cleanup.sweep(), { drafts: 0, segments: 0, videos: 0, leftovers: 0, cache: 0, bytes: 0 }, 'a second run finds nothing');
});

test('the disk warning: less free space than asked for is reported in the log', { skip: !enabled }, async () => {
    const warnings = [];
    const cleanup = createStorageCleanup({ db, root: storage, env: { ECS_DISK_MIN_FREE_GB: '100000' }, log: { log() {}, warn: text => warnings.push(text), error() {} } });
    const report = await cleanup.run();
    assert.equal(report.low, true);
    assert.match(warnings[0], /DISK SPACE LOW for the skit storage/);
});
