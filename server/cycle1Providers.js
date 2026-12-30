const OpenAI = require('openai');
const { SKIT_SCHEMA } = require('./cycle1Model');
function audioError(message, code, retryable = true) {
    const error = new Error(message); error.status = 503; error.code = code; error.retryable = retryable; return error;
}
// The skit (SKIT_SCHEMA) by default; the narrative (simulation type 1) passes its own schema and name.
function createEngine1(env = process.env, { schema = SKIT_SCHEMA, name = 'ecs_cycle1_skit', what = 'skit' } = {}) {
    return async (messages, signal) => {
        if (!env.NAVIGATOR_CLAUDE_API_KEY) { const error = new Error('Engine 1 is not configured on the server.'); error.status = 503; throw error; }
        const client = new OpenAI({ baseURL: 'https://api.ai.it.ufl.edu/v1', apiKey: env.NAVIGATOR_CLAUDE_API_KEY, timeout: 65000, maxRetries: 0 });
        let result;
        try {
            result = await client.chat.completions.create({ model: env.ECS_ENGINE1_MODEL || 'claude-4.6-sonnet', max_tokens: 12000, response_format: { type: 'json_schema', json_schema: { name, strict: true, schema } }, messages }, { signal });
        } catch (cause) {
            const error = new Error(cause.status === 429
                ? 'The university Claude quota is busy. Please retry Spin later.'
                : 'The university Claude service could not complete this Spin. Check the service configuration or retry later.');
            error.status = signal?.aborted || cause.name === 'APIConnectionTimeoutError' ? 504 : 503;
            throw error;
        }
        if (result.choices?.[0]?.finish_reason === 'length') {
            const error = new Error(`Engine 1 returned an incomplete ${what}.`);
            error.status = 422;
            throw error;
        }
        return JSON.parse(result.choices?.[0]?.message?.content || 'null');
    };
}
// German speech comes from the Chatterbox container (tts/). One voice, German only.
// The generation settings live in the tts service (TTS_EXAGGERATION, TTS_CFG_WEIGHT, TTS_TEMPERATURE). This label names them so that
// audio made with other settings counts as out of date; change ECS_SPEECH_VOICE whenever those settings change.
// Part of the speech cache key: change it when the voice changes, so old audio is not replayed.
const VOICE_SETTINGS = 'chatterbox-de de_f1 e0.25 c0.2 t0.05';
function ttsConfig(env = process.env) {
    const baseURL = (env.TTS_BASE_URL || 'http://tts:8000/v1').replace(/\/+$/, '');
    return { configured: !!baseURL, baseURL, apiKey: env.TTS_API_KEY || '', voice: 'default', model: 'chatterbox', language: 'de', engine: 'Chatterbox', settings: env.ECS_SPEECH_VOICE || VOICE_SETTINGS };
}
// `signal` stops the request when the student stops the draft audio.
async function synthesize(text, env = process.env, signal) {
    const config = ttsConfig(env);
    const base = new URL(config.baseURL + '/');
    if (!['https:', 'http:'].includes(base.protocol) || base.username || base.password || base.search || base.hash) throw new Error('Invalid TTS_BASE_URL.');
    let response;
    try {
        // The first request after a start also loads the model, which can take a minute on a CPU.
        response = await fetch(new URL('audio/speech', base), { method: 'POST', redirect: 'error', signal: AbortSignal.any([AbortSignal.timeout(240000), ...(signal ? [signal] : [])]), headers: { 'Content-Type': 'application/json', ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}) }, body: JSON.stringify({ model: config.model, input: text, voice: config.voice, response_format: 'wav', lang_code: config.language }) });
    } catch (error) {
        if (signal?.aborted) throw audioError('Draft audio was stopped.', 'TTS_STOPPED', false);
        if (error?.name === 'TimeoutError') throw audioError('The speech service took longer than 4 minutes for this line. Retry, or shorten the line.', 'TTS_TIMEOUT');
        throw audioError('The speech service is not reachable. Check that the tts container is running, then retry.', 'TTS_UNREACHABLE'); }
    if (!response.ok) {
        // Do not expose the service body: it can contain request text.
        if (response.status === 401) throw audioError('The speech service rejected the API key (HTTP 401). Check TTS_API_KEY.', 'TTS_AUTH', false);
        throw audioError(`The speech service could not generate this line (HTTP ${response.status}). Please retry.`, 'TTS_SERVICE');
    }
    const chunks = []; let size = 0;
    for await (const chunk of response.body) { size += chunk.length; if (size > 20 * 1024 * 1024) throw new Error('Speech audio exceeds 20 MiB.'); chunks.push(chunk); }
    const buffer = Buffer.concat(chunks);
    if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') throw new Error('The speech service returned an unsupported audio response.');
    return buffer;
}
module.exports = { createEngine1, ttsConfig, synthesize };
