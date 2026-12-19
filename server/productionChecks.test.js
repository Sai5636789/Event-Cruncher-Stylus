const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { checkConfig, enforce, databaseSsl } = require('./productionChecks');

const GOOD = {
    NODE_ENV: 'production', ECS_AUTH_MODE: 'shibboleth', ECS_SHIB_PROXY_SECRET: 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90',
    ECS_SHIB_ISSUER: 'https://idp.example.edu/idp', ECS_ALLOWED_ORIGINS: 'https://ecs.example.edu',
    MYSQL_HOST: 'db.internal', MYSQL_SSL: 'true', MYSQL_USER: 'ecs_app', MYSQL_PASSWORD: 'k7Qz-93mVx2pLd8Rw', MYSQL_DATABASE: 'ecsdb',
    ECS_BIND_HOST: '127.0.0.1', NAVIGATOR_CLAUDE_API_KEY: 'x', NAVIGATOR_TOOLKIT_API_KEY: 'y',
};
const problems = overrides => checkConfig({ ...GOOD, ...overrides }).errors;

test('a complete, safe production configuration passes without warnings', () => {
    assert.deepEqual(checkConfig(GOOD), { errors: [], warnings: [], production: true });
});

test('developer machines are not held to the production rules', () => {
    for (const env of [{}, { NODE_ENV: 'development', MYSQL_PASSWORD: 'mysql', MYSQL_USER: 'root', ECS_LOCAL_ADMIN: 'true' }]) {
        assert.deepEqual(checkConfig(env).errors, []);
    }
    assert.match(checkConfig({ NODE_ENV: 'development', ECS_AUTH_MODE: 'shibboleth' }).warnings[0], /not "production"/);
});

test('the database must be configured explicitly, with a dedicated user and a strong password', () => {
    for (const name of ['MYSQL_HOST', 'MYSQL_USER', 'MYSQL_PASSWORD', 'MYSQL_DATABASE']) {
        assert.ok(problems({ [name]: '' }).some(m => m.startsWith(name + ' must be set')), name);
    }
    assert.ok(problems({ MYSQL_USER: 'root' }).some(m => /not root/.test(m)));
    assert.ok(problems({ MYSQL_USER: 'ROOT' }).some(m => /not root/.test(m)), 'case-insensitive');
    for (const weak of ['mysql', 'Password', 'changeme', 'ECSDB']) assert.ok(problems({ MYSQL_PASSWORD: weak }).some(m => /well-known/.test(m)), weak);
    assert.ok(problems({ MYSQL_USER: 'ecs_app', MYSQL_PASSWORD: 'ecs_app' }).some(m => /well-known/.test(m)), 'password equal to user');
    assert.ok(problems({ MYSQL_PASSWORD: 'short-1' }).some(m => /at least 12/.test(m)));
});

test('database traffic must be encrypted unless the database is on the same machine, with certificate checking on', () => {
    assert.ok(problems({ MYSQL_HOST: 'db.internal', MYSQL_SSL: '' }).some(m => /MYSQL_SSL=true is required/.test(m)));
    assert.deepEqual(problems({ MYSQL_HOST: 'db.internal', MYSQL_SSL: 'true' }), []);
    for (const host of ['127.0.0.1', 'localhost', '::1']) assert.deepEqual(problems({ MYSQL_HOST: host, MYSQL_SSL: '' }), [], host);
    assert.ok(problems({ MYSQL_HOST: 'db.internal', MYSQL_SSL: 'true', MYSQL_SSL_REJECT_UNAUTHORIZED: 'false' }).some(m => /disables verification/.test(m)));
});

test('TLS options: off by default, verified by default, and a CA file is read', () => {
    assert.equal(databaseSsl({}), undefined);
    assert.deepEqual(databaseSsl({ MYSQL_SSL: 'true' }), {});
    assert.deepEqual(databaseSsl({ MYSQL_SSL: 'true', MYSQL_SSL_REJECT_UNAUTHORIZED: 'false' }), { rejectUnauthorized: false });
    assert.ok(Buffer.isBuffer(databaseSsl({ MYSQL_SSL: 'true', MYSQL_SSL_CA: __filename }).ca));
});

test('production must use Shibboleth with a real proxy secret, and no local admin', () => {
    assert.ok(problems({ ECS_AUTH_MODE: 'dev' }).some(m => /must be "shibboleth"/.test(m)));
    assert.ok(problems({ ECS_SHIB_PROXY_SECRET: '0'.repeat(64) }).some(m => /placeholder/.test(m)));
    assert.ok(problems({ ECS_SHIB_PROXY_SECRET: 'ab'.repeat(32) }).some(m => /placeholder/.test(m)));
    assert.ok(problems({ ECS_LOCAL_ADMIN: 'true' }).some(m => /ECS_LOCAL_ADMIN/.test(m)));
    assert.ok(problems({ ECS_LOCAL_ADMIN: 'TRUE' }).some(m => /ECS_LOCAL_ADMIN/.test(m)));
    assert.deepEqual(problems({ ECS_LOCAL_ADMIN: 'false' }), []);
});

test('the listening address must be chosen on purpose; all-interfaces is allowed with a warning', () => {
    assert.ok(problems({ ECS_BIND_HOST: '' }).some(m => /ECS_BIND_HOST must be set/.test(m)));
    const open = checkConfig({ ...GOOD, ECS_BIND_HOST: '0.0.0.0' });
    assert.deepEqual(open.errors, []);
    assert.match(open.warnings[0], /every network interface/);
});

test('missing AI keys are warnings, not startup failures', () => {
    const result = checkConfig({ ...GOOD, NAVIGATOR_CLAUDE_API_KEY: '', NAVIGATOR_TOOLKIT_API_KEY: '' });
    assert.deepEqual(result.errors, []);
    assert.equal(result.warnings.length, 2);
});

test('every problem is reported together, and no secret value is ever printed', () => {
    const bad = { ...GOOD, MYSQL_USER: 'root', MYSQL_PASSWORD: 'mysql', ECS_LOCAL_ADMIN: 'true', ECS_BIND_HOST: '', ECS_SHIB_PROXY_SECRET: '0'.repeat(64) };
    const lines = []; let exitCode;
    enforce(bad, { warn: m => lines.push(m), error: m => lines.push(m) }, code => { exitCode = code; });
    assert.equal(exitCode, 1);
    const text = lines.join('\n');
    for (const expected of [/not root/, /well-known/, /ECS_LOCAL_ADMIN/, /ECS_BIND_HOST/, /placeholder/]) assert.match(text, expected);
    for (const secret of ['mysql', '0'.repeat(64)]) assert.ok(!text.includes(`=${secret}`) && !text.includes(`"${secret}"`), 'secret value not echoed');
    let ok = true; enforce(GOOD, { warn() {}, error() { ok = false; } }, () => { ok = false; });
    assert.ok(ok, 'a good configuration does not exit');
});

// The real server, started the way a deployment would start it.
function boot(env) {
    return new Promise(resolve => {
        const child = spawn(process.execPath, ['server.js'], { cwd: __dirname, env: { PATH: process.env.PATH, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '';
        child.stdout.on('data', c => { out += c; }); child.stderr.on('data', c => { out += c; });
        const timer = setTimeout(() => { child.kill(); resolve({ code: 'timeout', out }); }, 20000);
        child.on('exit', code => { clearTimeout(timer); resolve({ code, out }); });
    });
}
test('the real server refuses to start in production with the old default database login', async () => {
    const { code, out } = await boot({ ...GOOD, MYSQL_USER: 'root', MYSQL_PASSWORD: 'mysql', PORT: '4577' });
    assert.equal(code, 1);
    assert.match(out, /Refusing to start in production with unsafe settings/);
    assert.match(out, /not root/);
    assert.ok(!/Server started/.test(out), 'it never began listening');
});
test('the real server exits (so the host can restart it) when production cannot reach its database', async () => {
    const { code, out } = await boot({ ...GOOD, MYSQL_HOST: '127.0.0.1', PORT: '4578', MYSQL_PORT: '1' });
    assert.equal(code, 1);
    assert.match(out, /Could not connect to MySQL/);
});
