// Refuse to start in production with settings that are only acceptable on a developer's machine.
// Every problem is reported at once, and a secret's value is never printed.
const WEAK_PASSWORDS = new Set(['mysql', 'password', 'root', 'admin', 'changeme', 'change-me', 'secret', 'ecs', 'ecsdb', 'letmein', 'qwerty']);
const REQUIRED_DATABASE = ['MYSQL_HOST', 'MYSQL_USER', 'MYSQL_PASSWORD', 'MYSQL_DATABASE'];
const ALL_INTERFACES = new Set(['0.0.0.0', '::', '[::]']);

function checkConfig(env = process.env) {
    const errors = [], warnings = [];
    const production = env.NODE_ENV === 'production';
    const mode = env.ECS_AUTH_MODE || (production ? 'shibboleth' : 'dev');

    if (!production) {
        if (mode === 'shibboleth') warnings.push('ECS_AUTH_MODE=shibboleth but NODE_ENV is not "production": plain-HTTP origins and the local admin dashboard are still allowed. Set NODE_ENV=production for a real deployment.');
        return { errors, warnings, production };
    }

    // Database: no built-in defaults, no administrator account, no well-known password.
    for (const name of REQUIRED_DATABASE) {
        if (!String(env[name] || '').trim()) errors.push(`${name} must be set explicitly in production (there is no default).`);
    }
    const user = String(env.MYSQL_USER || '').trim(), password = String(env.MYSQL_PASSWORD || '');
    if (user && user.toLowerCase() === 'root') errors.push('MYSQL_USER must be a dedicated database user with access to this one database, not root.');
    if (password) {
        if (WEAK_PASSWORDS.has(password.toLowerCase()) || (user && password.toLowerCase() === user.toLowerCase())) errors.push('MYSQL_PASSWORD is a well-known or guessable value. Use a long random secret.');
        else if (password.length < 12) errors.push('MYSQL_PASSWORD must be at least 12 characters (a long random secret).');
    }

    // Student work crosses this connection: encrypt it unless the database runs on this same machine.
    const encrypted = String(env.MYSQL_SSL || '').toLowerCase() === 'true';
    const sameMachine = ['localhost', '127.0.0.1', '::1'].includes(String(env.MYSQL_HOST || '').trim().toLowerCase());
    if (!encrypted && !sameMachine && String(env.MYSQL_HOST || '').trim()) errors.push('MYSQL_SSL=true is required in production when the database is not on this machine (set MYSQL_SSL_CA to your certificate authority file if it is not publicly trusted).');
    if (String(env.MYSQL_SSL_REJECT_UNAUTHORIZED || '').toLowerCase() === 'false') errors.push('MYSQL_SSL_REJECT_UNAUTHORIZED=false must not be set in production: it disables verification of the database certificate.');

    // Identity: the proxy secret is the only thing that proves a request came from the Shibboleth proxy.
    if (mode !== 'shibboleth') errors.push('ECS_AUTH_MODE must be "shibboleth" in production.');
    const secret = String(env.ECS_SHIB_PROXY_SECRET || '');
    if (/^[a-f0-9]{64}$/.test(secret) && new Set(secret).size < 8) errors.push('ECS_SHIB_PROXY_SECRET looks like a placeholder (too few distinct characters). Generate one with: openssl rand -hex 32');

    // The local instructor dashboard has no login of its own; it is for developer machines only.
    if (String(env.ECS_LOCAL_ADMIN || '').toLowerCase() === 'true') errors.push('ECS_LOCAL_ADMIN=true must not be set in production.');
    if (env.ECS_DEV_SESSION_SECRET) warnings.push('ECS_DEV_SESSION_SECRET is set but unused in production. Remove it.');

    // The backend must only be reachable by the trusted proxy, so the listening address has to be a deliberate choice.
    const bind = String(env.ECS_BIND_HOST || '').trim();
    if (!bind) errors.push('ECS_BIND_HOST must be set in production (for example 127.0.0.1, or the private address the proxy connects to).');
    else if (ALL_INTERFACES.has(bind)) warnings.push(`ECS_BIND_HOST=${bind} listens on every network interface. Make sure only the trusted proxy can reach this port (firewall or private container network).`);

    // Optional features: say so, rather than failing later in front of a student.
    if (!env.NAVIGATOR_CLAUDE_API_KEY) warnings.push('NAVIGATOR_CLAUDE_API_KEY is not set: AI evaluation, simulation and Cycle 1 generation will be unavailable.');
    if (!env.NAVIGATOR_TOOLKIT_API_KEY) warnings.push('NAVIGATOR_TOOLKIT_API_KEY is not set: the Navigator chat will be unavailable.');
    return { errors, warnings, production };
}

// TLS options for the MySQL connection. Verifies the database's certificate unless explicitly told not to (never allowed in production).
function databaseSsl(env = process.env) {
    if (String(env.MYSQL_SSL || '').toLowerCase() !== 'true') return undefined;
    const options = {};
    if (env.MYSQL_SSL_CA) options.ca = require('node:fs').readFileSync(env.MYSQL_SSL_CA);
    if (String(env.MYSQL_SSL_REJECT_UNAUTHORIZED || '').toLowerCase() === 'false') options.rejectUnauthorized = false;
    return options;
}

// Called once at startup. Exits with a clear message instead of running unsafely.
function enforce(env = process.env, log = console, exit = code => process.exit(code)) {
    const { errors, warnings } = checkConfig(env);
    for (const message of warnings) log.warn('[config] warning: ' + message);
    if (errors.length) {
        log.error('[config] Refusing to start in production with unsafe settings:\n' + errors.map(message => '  - ' + message).join('\n'));
        exit(1);
    }
    return { errors, warnings };
}
module.exports = { checkConfig, enforce, databaseSsl, WEAK_PASSWORDS };
