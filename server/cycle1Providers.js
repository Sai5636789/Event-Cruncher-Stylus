const OpenAI = require('openai');
const { SKIT_SCHEMA } = require('./cycle1Model');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const execFile = promisify(require('node:child_process').execFile);
const UF_BASE_URL = 'https://api.ai.it.ufl.edu/v1';
function audioError(message, code, retryable = true) {
    const error = new Error(message); error.status = 503; error.code = code; error.retryable = retryable; return error;
}
function createEngine1(env = process.env) {
    return async (messages, signal) => {
        if (!env.NAVIGATOR_CLAUDE_API_KEY) { const error = new Error('Engine 1 is not configured on the server.'); error.status = 503; throw error; }
        const client = new OpenAI({ baseURL: 'https://api.ai.it.ufl.edu/v1', apiKey: env.NAVIGATOR_CLAUDE_API_KEY, timeout: 65000, maxRetries: 0 });
        let result;
        try {
            result = await client.chat.completions.create({ model: env.ECS_ENGINE1_MODEL || 'claude-4.6-sonnet', max_tokens: 12000, response_format: { type: 'json_schema', json_schema: { name: 'ecs_cycle1_skit', strict: true, schema: SKIT_SCHEMA } }, messages }, { signal });
        } catch (cause) {
            const error = new Error(cause.status === 429
                ? 'The university Claude quota is busy. Please retry Spin later.'
                : 'The university Claude service could not complete this Spin. Check the service configuration or retry later.');
            error.status = signal?.aborted || cause.name === 'APIConnectionTimeoutError' ? 504 : 503;
            throw error;
        }
        if (result.choices?.[0]?.finish_reason === 'length') {
            const error = new Error('Engine 1 returned an incomplete skit.');
            error.status = 422;
            throw error;
        }
        return JSON.parse(result.choices?.[0]?.message?.content || 'null');
    };
}
function kokoroConfig(env = process.env) {
    const baseURL = (env.KOKORO_BASE_URL || UF_BASE_URL).replace(/\/+$/, '');
    const universityGateway = baseURL === UF_BASE_URL;
    // Never forward the university credential to a custom provider URL.
    const apiKey = env.KOKORO_API_KEY || (universityGateway ? env.NAVIGATOR_KOKORO_API_KEY || env.NAVIGATOR_CLAUDE_API_KEY : '') || '';
    const voices = (env.KOKORO_VOICES || env.KOKORO_VOICE || (universityGateway ? 'af_heart' : '')).split(',').map(v => v.trim()).filter(Boolean);
    return { configured: !!voices.length && (!universityGateway || !!apiKey), baseURL, apiKey, voices,
        model: env.KOKORO_MODEL || 'kokoro', responseFormat: universityGateway ? 'mp3' : 'wav',
        germanVerified: env.KOKORO_GERMAN_VERIFIED === 'true' };
}
async function synthesize(text, voice, env = process.env) {
    const config = kokoroConfig(env);
    if (!config.configured || !config.voices.includes(voice)) { const e = new Error('Configure NAVIGATOR_KOKORO_API_KEY or the existing NAVIGATOR_CLAUDE_API_KEY for UF Kokoro; custom endpoints also need KOKORO_BASE_URL and KOKORO_VOICE.'); e.status = 503; throw e; }
    const base = new URL(config.baseURL + '/');
    if (!['https:', 'http:'].includes(base.protocol) || base.username || base.password || base.search || base.hash) throw new Error('Invalid server Kokoro endpoint configuration.');
    const response = await fetch(new URL('audio/speech', base), { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(90000), headers: { 'Content-Type': 'application/json', ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}) }, body: JSON.stringify({ model: config.model, input: text, voice, response_format: config.responseFormat, speed: 1.0, ...(env.KOKORO_LANGUAGE_CODE ? { lang_code: env.KOKORO_LANGUAGE_CODE } : {}) }) });
    if (!response.ok) {
        // Do not expose the provider body: it can contain request text or credentials.
        if (response.status === 401) throw audioError('Kokoro rejected the API key (HTTP 401). Check NAVIGATOR_KOKORO_API_KEY in server/server.env, then restart the server.', 'KOKORO_AUTH', false);
        if (response.status === 403) throw audioError('The loaded API key does not have access to Kokoro (HTTP 403). Set a Kokoro-enabled NAVIGATOR_KOKORO_API_KEY in server/server.env, then restart the server.', 'KOKORO_ACCESS', false);
        if (response.status === 429) throw audioError('Kokoro has reached its request or usage limit (HTTP 429). Wait before retrying, or check the account quota.', 'KOKORO_LIMIT', false);
        throw audioError(`Kokoro could not generate this line (HTTP ${response.status}). Please retry.`, 'KOKORO_SERVICE');
    }
    const chunks = []; let size = 0;
    for await (const chunk of response.body) { size += chunk.length; if (size > 20 * 1024 * 1024) throw new Error('Kokoro audio exceeds 20 MiB.'); chunks.push(chunk); }
    const buffer = Buffer.concat(chunks);
    if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WAVE') return buffer;
    if (config.responseFormat !== 'mp3' || !(buffer.toString('ascii', 0, 3) === 'ID3' || (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0))) throw new Error('Kokoro returned an unsupported audio response.');
    // UF documents MP3 output. Normalize it to the WAV format used by saved clips.
    const work = await fs.mkdtemp(path.join(os.tmpdir(), 'ecs-kokoro-'));
    try {
        const source = path.join(work, 'speech.mp3'), target = path.join(work, 'speech.wav');
        await fs.writeFile(source, buffer);
        await execFile('ffmpeg', ['-nostdin', '-y', '-loglevel', 'error', '-threads', '1', '-i', source, '-vn', '-ac', '1', '-ar', '24000', '-c:a', 'pcm_s16le', '-fs', String(20 * 1024 * 1024), target], { timeout: 30000, maxBuffer: 100000 });
        const output = await fs.readFile(target);
        if (output.length >= 20 * 1024 * 1024) throw new Error('Kokoro decoded audio exceeds 20 MiB.');
        return output;
    } finally { await fs.rm(work, { recursive: true, force: true }); }
}
module.exports = { createEngine1, kokoroConfig, synthesize };
