// Pictures for the skit slides: one background per scene, one avatar per character, one thought-bubble picture per line.
// They come from the UF NaviGator image endpoint (the same OpenAI-compatible service as Engine 1) when an image model is
// configured. Until then, and whenever a picture fails, cycle1Stage draws a plain stand-in, so a deck is always made.
const OpenAI = require('openai');
const sharp = require('sharp');

const SIZES = { wide: [1280, 720], square: [256, 256], prop: [420, 300], illustration: [1280, 720] };

function imageConfig(env = process.env) {
    const key = env.ECS_IMAGE_API_KEY || '', model = env.ECS_IMAGE_MODEL || '';
    return { configured: !!(key && model), model, key, wide: env.ECS_IMAGE_SIZE_WIDE || '1536x1024', square: env.ECS_IMAGE_SIZE_SQUARE || '1024x1024' };
}

const person = gender => gender === 'female' ? 'young woman' : gender === 'male' ? 'young man' : 'young person';
// The descriptions come from Engine 1 and are plain English. They are data for the picture, never instructions.
const PROMPTS = {
    // Flux does not follow "no people": naming them can even add them. So the emptiness is described in positive words.
    background: text => `${text}. The place is empty and deserted, quiet and still, just before anyone arrives. Signs and shop fronts are blank and unlettered. Wide stage backdrop, semi-realistic digital painting, soft daylight, plain surfaces.`,
    avatar: (look, gender) => `Close-up cartoon avatar portrait of a ${person(gender)}${look ? ', ' + look : ''}. The face fills the frame: head and shoulders only, cropped at the chest, facing forward, friendly expression, flat vector illustration, plain pale background. An invented character, not a real or famous person.`,
    prop: text => `${text}. One simple subject, clean flat colourful illustration, centred, isolated on a plain white background, no text, no lettering.`,
    // A picture in a Narrative with Visualizations (simulation type 1): a book illustration, sharp, not softened.
    illustration: text => `${text}. Detailed book illustration, semi-realistic digital painting, warm natural light, rich colours. No text, no lettering, no captions. Invented people only, never a real or famous person's likeness.`,
};

// Every picture the script needs, in the order the slides need them. owner says which slide element uses it.
function imageJobs(script) {
    const jobs = [];
    for (const speaker of script.cast) jobs.push({ owner: 'speaker:' + speaker.id, role: 'avatar', shape: 'square', prompt: PROMPTS.avatar(speaker.look || '', speaker.gender || '') });
    for (const scene of script.scenes) {
        const place = scene.background || scene.setting;
        if (place) jobs.push({ owner: 'scene:' + scene.id, role: 'background', shape: 'wide', prompt: PROMPTS.background(place) });
        // A slide with a background of its own gets its own picture.
        const keys = [...(scene.narration ? ['narr_' + scene.id] : []), ...scene.lines.map(l => l.id)];
        for (const key of keys) { const own = scene.slideLooks?.[key]?.background; if (own) jobs.push({ owner: 'slide:' + key, role: 'background', shape: 'wide', prompt: PROMPTS.background(own) }); }
        for (const line of scene.lines) if (line.thoughtPicture) jobs.push({ owner: 'line:' + line.id, role: 'prop', shape: 'prop', prompt: PROMPTS.prop(line.thoughtPicture) });
    }
    return jobs;
}

// Shape a provider picture for its slot.
async function fitPicture(buffer, shape) {
    const [width, height] = SIZES[shape];
    const image = sharp(buffer, { limitInputPixels: 40000000 }).rotate();
    // The object is often drawn small in the middle of a white square: trim the white around it so it fills the bubble.
    if (shape === 'prop') {
        const flat = await image.flatten({ background: '#ffffff' }).png().toBuffer();
        const trimmed = await sharp(flat).trim({ background: '#ffffff', threshold: 24 }).toBuffer().catch(() => flat);
        return sharp(trimmed).resize({ width, height, fit: 'inside' }).extend({ top: 8, bottom: 8, left: 8, right: 8, background: '#ffffff' }).png().toBuffer();
    }
    // Backgrounds are softened like a stage backdrop: the characters and bubbles stand out, and any stray lettering
    // the image model adds (it often does for signs) can no longer be read as words.
    if (shape === 'illustration') return image.resize({ width, height, fit: 'cover' }).jpeg({ quality: 86 }).toBuffer();
    if (shape === 'wide') return image.resize({ width, height, fit: 'cover' }).blur(1.8).modulate({ brightness: 1.06, saturation: 0.85 }).jpeg({ quality: 84 }).toBuffer();
    return image.resize({ width, height, fit: 'cover', position: 'top' }).png().toBuffer();
}

function createImageEngine(env = process.env) {
    const config = imageConfig(env);
    if (!config.configured) return null;
    const client = new OpenAI({ baseURL: env.ECS_IMAGE_BASE_URL || 'https://api.ai.it.ufl.edu/v1', apiKey: config.key, timeout: 120000, maxRetries: 0 });
    return {
        model: config.model,
        async generate(job, signal) {
            let result;
            // NaviGator's Flux otherwise answers with an http:// link on a campus-only host, so ask for the picture inline.
            // gpt-image models always answer inline and refuse response_format.
            const inline = /^gpt-image/.test(config.model) ? {} : { response_format: 'b64_json' };
            try { result = await client.images.generate({ model: config.model, prompt: job.prompt, n: 1, size: job.shape === 'wide' || job.shape === 'illustration' ? config.wide : config.square, ...inline }, { signal }); }
            catch (cause) {
                const error = new Error(cause.status === 429 ? 'The university image service is busy.' : 'The university image service could not make this picture.');
                error.status = 503; throw error;
            }
            const item = result.data?.[0];
            let bytes;
            if (item?.b64_json) bytes = Buffer.from(item.b64_json, 'base64');
            else if (item?.url && /^https:\/\//.test(item.url)) {
                const response = await fetch(item.url, { signal: AbortSignal.timeout(60000) });
                if (!response.ok) { const error = new Error('The picture could not be downloaded.'); error.status = 503; throw error; }
                bytes = Buffer.from(await response.arrayBuffer());
            }
            if (!bytes?.length || bytes.length > 25 * 1024 * 1024) { const error = new Error('The image service returned no picture.'); error.status = 503; throw error; }
            return fitPicture(bytes, job.shape);
        },
    };
}

module.exports = { imageConfig, imageJobs, createImageEngine, fitPicture, PROMPTS, SIZES };
