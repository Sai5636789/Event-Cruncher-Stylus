// The skit as slides, in the style of the class's example online skit: a speech panel with the speaker's name and line at
// the top, the characters on one stage per scene (portrait head on a silhouette body), a thought bubble rising from the
// speaker with a picture of what the line is about, and reaction icons above the listeners. Characters can walk in.
// One layout feeds three outputs: slide pictures (the player during Spin), the editable PowerPoint and the MP4.
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const sharp = require('sharp');
const AdmZip = require('adm-zip');
const PptxGenJS = require('pptxgenjs');

const W = 1280, H = 720, PX = 96;                       // 96 px per inch, so the canvas is the 13.33 × 7.5 in wide slide
const RENDER = 'stage-3';                                // change when the drawing changes, so saved slide pictures are redrawn
const WALK_SECONDS = 2;
const FONT = "DejaVu Sans, Arial, Helvetica, sans-serif";
const inch = v => Math.round(v / PX * 1000) / 1000;
const pt = px => Math.round(px * 0.75 * 10) / 10;
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const seedOf = text => parseInt(createHash('sha256').update(String(text)).digest('hex').slice(0, 8), 16);
const pick = (seed, list) => list[seedOf(seed) % list.length];
const hashOf = value => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');

function wrap(value, width) {
    const rows = [];
    for (const paragraph of String(value || '').split('\n')) {
        let row = '';
        for (const token of paragraph.split(/\s+/).filter(Boolean)) {
            for (let offset = 0; offset < token.length; offset += width) {
                const word = token.slice(offset, offset + width);
                if ((row + ' ' + word).trim().length > width) { rows.push(row); row = ''; }
                row = (row + ' ' + word).trim();
            }
        }
        rows.push(row);
    }
    return rows;
}

// ---------- Which slides the skit has ----------
function plan(script) {
    const byId = new Map(script.cast.map(s => [s.id, s]));
    const slides = [{ key: 'title', kind: 'title', title: script.title, stage: script.cast.slice(0, 6).map(s => s.id), entering: [], pose: 'standing' }];
    for (const scene of script.scenes) {
        const stage = [...new Set([...(scene.onStage || []), ...scene.lines.map(l => l.speakerId), ...scene.lines.flatMap(l => (l.reactions || []).map(r => r.speakerId))])].filter(id => byId.has(id)).slice(0, 6);
        const base = { sceneId: scene.id, stage, pose: scene.pose === 'sitting' ? 'sitting' : 'standing' };
        let entering = (scene.entering || []).filter(id => stage.includes(id));
        if (scene.narration) { slides.push({ ...base, key: 'narr_' + scene.id, kind: 'narration', heading: scene.title, text: scene.narration, entering }); entering = []; }
        for (const line of scene.lines) {
            slides.push({ ...base, key: line.id, kind: 'line', lineId: line.id, speakerId: line.speakerId, name: byId.get(line.speakerId)?.name || '', direction: line.stageDirection || '', text: line.text, thoughtWords: line.thoughtWords || '', hasPicture: !!line.thoughtPicture, reactions: (line.reactions || []).filter(r => stage.includes(r.speakerId) && r.speakerId !== line.speakerId), entering });
            entering = [];
        }
    }
    return slides;
}
// What is spoken on a slide (its draft audio). The title slide is silent.
const spokenText = slide => slide.kind === 'line' ? slide.text : slide.kind === 'narration' ? slide.text : '';

// ---------- Where everything sits ----------
// The panel's rows are measured the same way they are drawn: a heading, a half-line gap, then the spoken text.
function panelOf(slide) {
    const heading = slide.kind === 'narration' ? slide.heading : `${slide.name}${slide.direction ? ` (${slide.direction})` : ''}:`;
    for (const size of [30, 26, 22, 19, 16]) {
        const headSize = slide.kind === 'narration' ? size + 2 : size;
        const rows = wrap(slide.text, Math.floor(1120 / (size * 0.54)));
        const headRows = wrap(heading, Math.floor(1120 / (headSize * 0.54)));
        const h = 22 + headRows.length * headSize * 1.3 + size * 0.5 + rows.length * size * 1.32 + 20;
        if (h <= 250 || size === 16) return { x: 40, y: 20, w: 1200, h: Math.max(140, Math.round(h)), heading, headRows, headSize, rows, size };
    }
}
function layout(slide) {
    const n = slide.stage.length;
    if (slide.kind === 'title') {
        const gap = n > 1 ? Math.min(270, 1000 / (n - 1)) : 0;
        return { actors: slide.stage.map((id, i) => { const cx = Math.round(640 + (i - (n - 1) / 2) * gap); return { id, i, cx, tag: { x: cx - 75, y: 72, w: 150, h: 38 }, portrait: { x: cx - 90, y: 124, w: 180, h: 180 } }; }) };
    }
    const sitting = slide.pose === 'sitting', bodyH = sitting ? 230 : 300, bodyW = sitting ? 190 : 150, bottom = 708;
    const spacing = n > 1 ? Math.min(230, 900 / (n - 1)) : 0;
    const actors = slide.stage.map((id, i) => {
        const cx = Math.round(720 + (i - (n - 1) / 2) * spacing), top = bottom - bodyH;
        const actor = { id, i, cx, body: { x: cx - bodyW / 2, y: top, w: bodyW, h: bodyH }, portrait: { x: cx - 56, y: top - 92, w: 112, h: 112 }, speaking: id === slide.speakerId };
        actor.right = Math.max(actor.body.x + actor.body.w, actor.portrait.x + actor.portrait.w);
        return actor;
    });
    const panel = panelOf(slide), result = { actors, panel, reactions: [] };
    const speaker = actors.find(a => a.speaking);
    if (slide.kind === 'line' && speaker && (slide.hasPicture || slide.thoughtWords)) {
        // The cloud goes in the free space beside the group, at head height, as in the example skit.
        // When both sides are crowded it floats above the heads instead, made smaller to fit under the panel.
        const groupLeft = Math.min(...actors.map(a => Math.min(a.body.x, a.portrait.x))), groupRight = Math.max(...actors.map(a => a.right));
        const leftFree = groupLeft - 30, rightFree = W - 30 - groupRight, panelBottom = panel.y + panel.h, headTop = Math.min(...actors.map(a => a.portrait.y));
        let w = 410, h = 236, cx, cy, side, above = false;
        // Beside the group only when the speaker is the one at that end; otherwise the dots would cross the others.
        const left = speaker === actors[0] && leftFree >= w * 0.85, right = speaker === actors[actors.length - 1] && rightFree >= w * 0.85;
        if (left || right) {
            side = left && (!right || leftFree >= rightFree) ? -1 : 1;
            cx = side < 0 ? Math.max(30 + w / 2, groupLeft - 14 - w / 2) : Math.min(W - 30 - w / 2, groupRight + 14 + w / 2);
            cy = clamp(speaker.portrait.y + 10, panelBottom + 18 + h / 2, 640 - h / 2);
        } else {
            side = speaker.cx > 640 ? -1 : 1;
            h = clamp(headTop - panelBottom - 30, 140, 236); w = Math.round(h * 1.7);
            cx = clamp(speaker.cx + side * w * 0.35, 30 + w / 2, W - 30 - w / 2); cy = panelBottom + 14 + h / 2; above = true;
        }
        // The dots rise from the cloud's edge to just above the speaker's head, so they pass over anyone standing between.
        // Above the heads, the dots drop from the bottom of the cloud to the speaker's head, clear of the words inside.
        const from = above ? { x: clamp(speaker.cx, cx - w * 0.3, cx + w * 0.3), y: cy + h * 0.5 } : { x: cx - side * w * 0.4, y: cy - h * 0.05 };
        const to = above ? { x: speaker.cx, y: speaker.portrait.y - 4 } : { x: speaker.cx + side * 40, y: speaker.portrait.y - 18 };
        const at = f => ({ x: Math.round(from.x + (to.x - from.x) * f), y: Math.round(from.y + (to.y - from.y) * f) });
        const words = !!slide.thoughtWords, picture = slide.hasPicture, scale = h / 236;
        result.thought = { cx, cy, w, h, dots: [{ ...at(0.4), r: 11 }, { ...at(0.75), r: 7 }],
            picture: picture ? { x: cx - 120 * scale, y: cy - (words ? 92 : 70) * scale, w: 240 * scale, h: (words ? 120 : 140) * scale } : null,
            words: words ? { x: cx - 170, y: picture ? cy + 36 * scale : cy - 24, w: 340, h: 48, size: Math.round(26 * Math.max(scale, 0.85)) } : null };
    }
    for (const actor of actors) {
        const icons = (slide.reactions || []).filter(r => r.speakerId === actor.id).map(r => r.icon).slice(0, 2);
        // On the upper corners of the listener's portrait, as the hearts are in the example skit (clear of the cloud).
        const corners = icons.length === 1 ? [actor.portrait.x + actor.portrait.w - 22] : [actor.portrait.x - 22, actor.portrait.x + actor.portrait.w - 22];
        icons.forEach((icon, k) => result.reactions.push({ icon, actorId: actor.id, x: corners[k], y: actor.portrait.y - 26, w: 44, h: 44 }));
    }
    return result;
}

// ---------- Drawn parts (silhouettes, icons, stand-in avatars and backgrounds) ----------
function bodySvg(gender, pose, w, h) {
    const X = f => (f * w).toFixed(1), Y = f => (f * h).toFixed(1), ink = '#121417';
    const arms = `<rect x="${X(0.03)}" y="${Y(0.1)}" width="${X(0.15)}" height="${Y(pose === 'sitting' ? 0.42 : 0.4)}" rx="${X(0.07)}" fill="${ink}"/><rect x="${X(0.82)}" y="${Y(0.1)}" width="${X(0.15)}" height="${Y(pose === 'sitting' ? 0.42 : 0.4)}" rx="${X(0.07)}" fill="${ink}"/>`;
    const neck = `<rect x="${X(0.41)}" y="0" width="${X(0.18)}" height="${Y(0.09)}" fill="${ink}"/>`;
    if (pose === 'sitting') {
        const torso = `<path d="M${X(0.12)} ${Y(0.08)} Q${X(0.5)} ${Y(0.02)} ${X(0.88)} ${Y(0.08)} L${X(0.78)} ${Y(0.56)} L${X(0.22)} ${Y(0.56)} Z" fill="${ink}"/>`;
        const lap = `<rect x="${X(0.18)}" y="${Y(0.52)}" width="${X(0.64)}" height="${Y(0.16)}" rx="${X(0.06)}" fill="${ink}"/>`;
        const shins = `<rect x="${X(0.22)}" y="${Y(0.64)}" width="${X(0.18)}" height="${Y(0.33)}" rx="${X(0.05)}" fill="${ink}"/><rect x="${X(0.6)}" y="${Y(0.64)}" width="${X(0.18)}" height="${Y(0.33)}" rx="${X(0.05)}" fill="${ink}"/>`;
        const chair = `<rect x="${X(0.06)}" y="${Y(0.66)}" width="${X(0.88)}" height="${Y(0.05)}" fill="#5b4632"/><rect x="${X(0.1)}" y="${Y(0.7)}" width="${X(0.05)}" height="${Y(0.3)}" fill="#5b4632"/><rect x="${X(0.85)}" y="${Y(0.7)}" width="${X(0.05)}" height="${Y(0.3)}" fill="#5b4632"/>`;
        const skirt = gender === 'female' ? `<path d="M${X(0.2)} ${Y(0.5)} L${X(0.8)} ${Y(0.5)} L${X(0.86)} ${Y(0.72)} L${X(0.14)} ${Y(0.72)} Z" fill="${ink}"/>` : '';
        return chair + neck + torso + arms + lap + skirt + shins;
    }
    const torso = gender === 'female'
        ? `<path d="M${X(0.14)} ${Y(0.08)} Q${X(0.5)} ${Y(0.03)} ${X(0.86)} ${Y(0.08)} L${X(0.72)} ${Y(0.42)} L${X(0.28)} ${Y(0.42)} Z" fill="${ink}"/><path d="M${X(0.28)} ${Y(0.4)} L${X(0.72)} ${Y(0.4)} L${X(0.88)} ${Y(0.72)} L${X(0.12)} ${Y(0.72)} Z" fill="${ink}"/>`
        : `<path d="M${X(0.12)} ${Y(0.08)} Q${X(0.5)} ${Y(0.02)} ${X(0.88)} ${Y(0.08)} L${X(0.76)} ${Y(0.52)} L${X(0.24)} ${Y(0.52)} Z" fill="${ink}"/>`;
    const legs = gender === 'female'
        ? `<rect x="${X(0.34)}" y="${Y(0.7)}" width="${X(0.12)}" height="${Y(0.27)}" rx="${X(0.04)}" fill="${ink}"/><rect x="${X(0.54)}" y="${Y(0.7)}" width="${X(0.12)}" height="${Y(0.27)}" rx="${X(0.04)}" fill="${ink}"/>`
        : `<rect x="${X(0.25)}" y="${Y(0.48)}" width="${X(0.22)}" height="${Y(0.49)}" rx="${X(0.05)}" fill="${ink}"/><rect x="${X(0.53)}" y="${Y(0.48)}" width="${X(0.22)}" height="${Y(0.49)}" rx="${X(0.05)}" fill="${ink}"/>`;
    const shoes = `<ellipse cx="${X(0.36)}" cy="${Y(0.975)}" rx="${X(0.14)}" ry="${Y(0.025)}" fill="${ink}"/><ellipse cx="${X(0.64)}" cy="${Y(0.975)}" rx="${X(0.14)}" ry="${Y(0.025)}" fill="${ink}"/>`;
    return neck + arms + torso + legs + shoes;
}
const ICON_SVG = {
    heart: '<path d="M32 56 C10 41 3 27 12 16 C20 7 29 10 32 18 C35 10 44 7 52 16 C61 27 54 41 32 56 Z" fill="#e0262b" stroke="#8c1418" stroke-width="2"/>',
    question: `<circle cx="32" cy="32" r="29" fill="#ffffff" stroke="#d32020" stroke-width="3"/><text x="32" y="45" font-family="${FONT}" font-size="40" font-weight="bold" text-anchor="middle" fill="#d32020">?</text>`,
    exclamation: `<circle cx="32" cy="32" r="29" fill="#ffffff" stroke="#e67700" stroke-width="3"/><text x="32" y="46" font-family="${FONT}" font-size="42" font-weight="bold" text-anchor="middle" fill="#e67700">!</text>`,
    thumbsUp: '<path d="M14 30 H24 V56 H14 Z" fill="#f2b705" stroke="#8a6500" stroke-width="2.5"/><path d="M26 30 L34 10 C38 6 44 9 42 16 L39 27 H52 C57 27 59 32 57 36 L52 52 C51 55 48 56 45 56 H26 Z" fill="#ffcc33" stroke="#8a6500" stroke-width="2.5"/>',
    laugh: '<circle cx="32" cy="32" r="28" fill="#ffd43b" stroke="#a37800" stroke-width="2.5"/><path d="M18 24 Q22 19 26 24 M38 24 Q42 19 46 24" stroke="#4a3500" stroke-width="3" fill="none"/><path d="M17 35 Q32 56 47 35 Z" fill="#7a1f1f"/>',
    sad: '<circle cx="32" cy="32" r="28" fill="#ffd43b" stroke="#a37800" stroke-width="2.5"/><circle cx="23" cy="25" r="3.5" fill="#4a3500"/><circle cx="41" cy="25" r="3.5" fill="#4a3500"/><path d="M20 46 Q32 34 44 46" stroke="#4a3500" stroke-width="3" fill="none"/><path d="M44 30 Q47 37 44 40 Q41 37 44 30 Z" fill="#4dabf7"/>',
    idea: '<circle cx="32" cy="26" r="17" fill="#ffe066" stroke="#a37800" stroke-width="2.5"/><rect x="25" y="42" width="14" height="10" rx="2" fill="#868e96"/><path d="M32 2 V6 M8 26 H12 M52 26 H56 M14 9 L17 12 M50 9 L47 12" stroke="#f08c00" stroke-width="3"/>',
    sleepy: `<text x="12" y="44" font-family="${FONT}" font-size="30" font-weight="bold" fill="#3b5bdb">Z</text><text x="34" y="30" font-family="${FONT}" font-size="22" font-weight="bold" fill="#5c7cfa">z</text>`,
};
const SKIN = ['#f3cfb3', '#e8b48f', '#c98a62', '#9a6440', '#6e4428'], HAIR = ['#2a1b12', '#5b3a1f', '#8a4b22', '#c9a15d', '#161616'], SHIRT = ['#2f6f8f', '#7a3e9d', '#2b8a3e', '#c2410c', '#334155', '#be185d'], BACK = ['#d8e9f2', '#e6e0f4', '#e3f0df', '#f4e6d8', '#e5e7eb'];
function avatarSvg(speaker) {
    const s = speaker.name + speaker.id, skin = pick(s + 'skin', SKIN), hair = pick(s + 'hair', HAIR), shirt = pick(s + 'shirt', SHIRT), back = pick(s + 'back', BACK);
    const female = speaker.gender === 'female', male = speaker.gender === 'male';
    const longHair = female ? `<path d="M70 92 Q64 210 52 236 L204 236 Q192 210 186 92 Z" fill="${hair}"/>` : '';
    const top = male ? `<path d="M80 100 Q78 52 128 48 Q178 52 176 100 Q166 74 128 72 Q90 74 80 100 Z" fill="${hair}"/>`
        : female ? `<path d="M76 108 Q72 46 128 44 Q184 46 180 108 Q160 70 128 76 Q104 70 76 108 Z" fill="${hair}"/>`
            : `<path d="M78 104 Q74 48 128 46 Q182 48 178 104 Q166 72 128 74 Q90 72 78 104 Z" fill="${hair}"/>`;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256"><rect width="256" height="256" fill="${back}"/>${longHair}
<path d="M40 256 Q46 196 128 190 Q210 196 216 256 Z" fill="${shirt}"/><rect x="110" y="150" width="36" height="46" fill="${skin}"/>
<ellipse cx="128" cy="116" rx="50" ry="60" fill="${skin}"/>${top}
<path d="M98 104 Q108 98 116 104 M140 104 Q148 98 158 104" stroke="#3b2a20" stroke-width="4" fill="none" stroke-linecap="round"/>
<circle cx="107" cy="118" r="6" fill="#2b2b2b"/><circle cx="149" cy="118" r="6" fill="#2b2b2b"/>
<path d="M108 148 Q128 162 148 148" stroke="#8a3b2e" stroke-width="5" fill="none" stroke-linecap="round"/></svg>`;
}
const INDOOR = /\b(room|kitchen|caf[eé]|restaurant|classroom|class|office|apartment|flat|inside|indoor|library|shop|store|bakery|hall|living|bedroom|dorm|lecture)\b/i;
function backgroundSvg(scene) {
    const text = `${scene.background || ''} ${scene.setting || ''}`;
    if (INDOOR.test(text)) return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect width="${W}" height="560" fill="#efe3cf"/><rect x="120" y="230" width="300" height="220" fill="#bfe3f5" stroke="#8b6f4e" stroke-width="10"/><line x1="270" y1="230" x2="270" y2="450" stroke="#8b6f4e" stroke-width="6"/><rect x="860" y="250" width="260" height="190" fill="#d9c7a7" stroke="#8b6f4e" stroke-width="8"/><rect y="540" width="${W}" height="20" fill="#8b6f4e"/><rect y="560" width="${W}" height="160" fill="#b88a5c"/></svg>`;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#6fa8dc"/><stop offset="1" stop-color="#d8ecfa"/></linearGradient></defs><rect width="${W}" height="${H}" fill="url(#sky)"/><circle cx="1060" cy="120" r="60" fill="#fff6c4"/><ellipse cx="300" cy="520" rx="520" ry="110" fill="#6aa84f"/><ellipse cx="980" cy="530" rx="560" ry="120" fill="#5b9a43"/><rect y="560" width="${W}" height="160" fill="#c9a46b"/><rect y="556" width="${W}" height="10" fill="#a8844f"/></svg>`;
}
const CLOUD = [[-0.3, 0.06, 0.3], [0, -0.13, 0.34], [0.3, 0.03, 0.3], [-0.12, 0.2, 0.27], [0.17, 0.21, 0.27], [-0.4, 0.16, 0.19], [0.4, 0.17, 0.19]];
function cloudSvg(t) {
    const ellipse = ([dx, dy, r], extra) => `<ellipse cx="${(t.cx + dx * t.w).toFixed(1)}" cy="${(t.cy + dy * t.h).toFixed(1)}" rx="${(r * t.w * 0.62 + extra).toFixed(1)}" ry="${(r * t.h + extra).toFixed(1)}"`;
    // Outline first, then the white fill on top, so only the outer edge of the cloud shows a line.
    return CLOUD.map(c => ellipse(c, 3) + ' fill="#2b2b2b"/>').join('') + CLOUD.map(c => ellipse(c, 0) + ' fill="#ffffff"/>').join('')
        + t.dots.map(d => `<circle cx="${d.x}" cy="${d.y}" r="${d.r}" fill="#ffffff" stroke="#2b2b2b" stroke-width="3"/>`).join('');
}

// ---------- Pictures, with drawn stand-ins ----------
// lookup(owner) returns a provider or student picture (Buffer) or null; anything missing is drawn.
function createArt(script, lookup) {
    const cache = new Map(), speakers = new Map(script.cast.map(s => [s.id, s])), scenes = new Map(script.scenes.map(s => [s.id, s]));
    const once = (key, make) => { if (!cache.has(key)) cache.set(key, make()); return cache.get(key); };
    return {
        background: sceneId => once('bg' + sceneId, async () => (await lookup('scene:' + sceneId)) || sharp(Buffer.from(backgroundSvg(scenes.get(sceneId) || {}))).jpeg({ quality: 86 }).toBuffer()),
        avatar: speakerId => once('av' + speakerId, async () => (await lookup('speaker:' + speakerId)) || sharp(Buffer.from(avatarSvg(speakers.get(speakerId) || { name: '?', id: speakerId }))).png().toBuffer()),
        prop: lineId => once('pr' + lineId, async () => lookup('line:' + lineId)),
        body: (speakerId, pose, w, h) => once(`body${speakers.get(speakerId)?.gender}${pose}${w}x${h}`, () => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w * 2}" height="${h * 2}"><g transform="scale(2)">${bodySvg(speakers.get(speakerId)?.gender, pose, w, h)}</g></svg>`)).png().toBuffer()),
        icon: name => once('icon' + name, () => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 64 64">${ICON_SVG[name] || ICON_SVG.question}</svg>`)).png().toBuffer()),
        signature: async () => ({ render: RENDER }),
    };
}
const uri = (buffer, type = 'image/png') => `data:${type};base64,${buffer.toString('base64')}`;
const isJpeg = buffer => buffer[0] === 0xff && buffer[1] === 0xd8;
const mimeOf = buffer => isJpeg(buffer) ? 'image/jpeg' : 'image/png';
const img = (buffer, box, extra = '') => `<image x="${box.x}" y="${box.y}" width="${box.w}" height="${box.h}" preserveAspectRatio="xMidYMid meet" xlink:href="${uri(buffer, mimeOf(buffer))}" ${extra}/>`;

// ---------- Slide picture (player frame and MP4 frame) ----------
// options.hide: actor ids left out (they walk in later). options.only: draw only these actors, on a transparent canvas.
async function slideSvg(slide, script, art, options = {}) {
    const names = new Map(script.cast.map(s => [s.id, s.name])), L = layout(slide), parts = [];
    const only = options.only ? new Set(options.only) : null, hide = new Set(options.hide || []);
    if (slide.kind === 'title') {
        parts.push(`<rect width="${W}" height="${H}" fill="#ffffff"/>`);
        for (const a of L.actors) {
            parts.push(`<rect x="${a.tag.x}" y="${a.tag.y}" width="${a.tag.w}" height="${a.tag.h}" rx="8" fill="#ffffff" stroke="#222" stroke-width="2"/><text x="${a.cx}" y="${a.tag.y + 27}" font-family="${FONT}" font-size="22" text-anchor="middle" fill="#111">${esc(names.get(a.id) || '')}</text>`);
            parts.push(img(await art.avatar(a.id), a.portrait), `<rect x="${a.portrait.x}" y="${a.portrait.y}" width="${a.portrait.w}" height="${a.portrait.h}" fill="none" stroke="#1d2430" stroke-width="3"/>`);
        }
        const rows = wrap(slide.title, 34).slice(0, 3);
        rows.forEach((row, i) => parts.push(`<text x="640" y="${440 + i * 66}" font-family="${FONT}" font-size="56" text-anchor="middle" fill="#111">${esc(row)}</text>`));
        parts.push(`<text x="640" y="${440 + rows.length * 66 + 10}" font-family="${FONT}" font-size="24" text-anchor="middle" fill="#444">${esc(L.actors.map(a => names.get(a.id)).join(' · '))}</text>`);
    } else {
        if (!only) parts.push(img(await art.background(slide.sceneId), { x: 0, y: 0, w: W, h: H }, 'preserveAspectRatio="xMidYMid slice"').replace('preserveAspectRatio="xMidYMid meet" ', ''));
        for (const a of L.actors) {
            if (only ? !only.has(a.id) : hide.has(a.id)) continue;
            parts.push(img(await art.body(a.id, slide.pose, a.body.w, a.body.h), a.body), img(await art.avatar(a.id), a.portrait),
                `<rect x="${a.portrait.x}" y="${a.portrait.y}" width="${a.portrait.w}" height="${a.portrait.h}" fill="none" stroke="${a.speaking ? '#e8a317' : '#1d2430'}" stroke-width="${a.speaking ? 5 : 3}"/>`);
        }
        if (!only) {
            for (const r of L.reactions) if (!hide.has(r.actorId)) parts.push(img(await art.icon(r.icon), r));
            if (L.thought) {
                const t = L.thought; parts.push(cloudSvg(t));
                const picture = t.picture && await art.prop(slide.lineId);
                if (picture) parts.push(img(picture, t.picture));
                if (t.words) parts.push(`<text x="${t.cx}" y="${(picture ? t.words.y : t.cy - 24) + 34}" font-family="${FONT}" font-size="${t.words.size}" font-weight="bold" text-anchor="middle" fill="#1d2430">${esc(slide.thoughtWords)}</text>`);
            }
            const p = L.panel;
            parts.push(`<rect x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}" rx="28" fill="#ffffff" fill-opacity="0.97" stroke="#2b2b2b" stroke-width="2.5"/>`);
            let y = p.y + 22;
            for (const row of p.headRows) { parts.push(`<text x="${p.x + 34}" y="${(y + p.headSize * 0.95).toFixed(1)}" font-family="${FONT}" font-size="${p.headSize}"${slide.kind === 'narration' ? ' font-weight="bold"' : ''} fill="#111">${esc(row)}</text>`); y += p.headSize * 1.3; }
            y += p.size * 0.5;
            for (const row of p.rows) { parts.push(`<text x="${p.x + 34}" y="${(y + p.size * 0.95).toFixed(1)}" font-family="${FONT}" font-size="${p.size}" fill="#111">${esc(row)}</text>`); y += p.size * 1.32; }
        }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${parts.join('')}</svg>`;
}
async function slidePicture(slide, script, art, options = {}) {
    const svg = Buffer.from(await slideSvg(slide, script, art, options));
    return options.only ? sharp(svg, { limitInputPixels: false }).png().toBuffer() : sharp(svg, { limitInputPixels: false }).flatten({ background: '#ffffff' }).jpeg({ quality: 86 }).toBuffer();
}

// ---------- PowerPoint (real, editable shapes) ----------
function timingXml(targets) {
    let id = 4;
    const effects = targets.map(t => { const a = ++id, b = ++id; return `<p:par><p:cTn id="${a}" presetID="63" presetClass="path" presetSubtype="0" accel="50000" decel="50000" fill="hold" nodeType="withEffect"><p:stCondLst><p:cond delay="0"/></p:stCondLst><p:childTnLst><p:animMotion origin="layout" path="M ${(-t.dx).toFixed(5)} 0 L 0 0 E" pathEditMode="relative" ptsTypes=""><p:cBhvr><p:cTn id="${b}" dur="${WALK_SECONDS * 1000}" fill="hold"/><p:tgtEl><p:spTgt spid="${t.spid}"/></p:tgtEl><p:attrNameLst><p:attrName>ppt_x</p:attrName><p:attrName>ppt_y</p:attrName></p:attrNameLst></p:cBhvr></p:animMotion></p:childTnLst></p:cTn></p:par>`; });
    return `<p:timing><p:tnLst><p:par><p:cTn id="1" dur="indefinite" restart="never" nodeType="tmRoot"><p:childTnLst><p:seq concurrent="1" nextAc="seek"><p:cTn id="2" dur="indefinite" nodeType="mainSeq"><p:childTnLst><p:par><p:cTn id="3" fill="hold"><p:stCondLst><p:cond delay="indefinite"/><p:cond evt="onBegin" delay="0"><p:tn val="2"/></p:cond></p:stCondLst><p:childTnLst><p:par><p:cTn id="4" fill="hold"><p:stCondLst><p:cond delay="0"/></p:stCondLst><p:childTnLst>${effects.join('')}</p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn><p:prevCondLst><p:cond evt="onPrev" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:prevCondLst><p:nextCondLst><p:cond evt="onNext" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:nextCondLst></p:seq></p:childTnLst></p:cTn></p:par></p:tnLst></p:timing>`;
}
const box = b => ({ x: inch(b.x), y: inch(b.y), w: inch(b.w), h: inch(b.h) });
async function exportPptx(script, version, target, art) {
    const pptx = new PptxGenJS(); pptx.layout = 'LAYOUT_WIDE'; pptx.author = 'True Digital Poiesis'; pptx.subject = `Skit draft · version ${version}`; pptx.title = script.title; pptx.lang = 'de-DE';
    pptx.theme = { headFontFace: 'Arial', bodyFontFace: 'Arial' };
    const names = new Map(script.cast.map(s => [s.id, s.name])), scenes = new Map(script.scenes.map(s => [s.id, s]));
    const slides = plan(script), walks = [];
    for (const slide of slides) {
        const s = pptx.addSlide(), L = layout(slide), name = id => names.get(id) || 'Figur';
        if (slide.kind === 'title') {
            s.background = { color: 'FFFFFF' };
            for (const a of L.actors) {
                s.addText(name(a.id), { ...box(a.tag), shape: pptx.ShapeType.roundRect, rectRadius: 0.08, fill: { color: 'FFFFFF' }, line: { color: '222222', width: 1.5 }, fontSize: 16, align: 'center', valign: 'middle', color: '111111', objectName: `${name(a.id)} name` });
                s.addImage({ data: uri(await art.avatar(a.id)), ...box(a.portrait), objectName: `${name(a.id)} avatar`, altText: `Avatar of ${name(a.id)}` });
            }
            s.addText(slide.title, { x: 0.6, y: 4.2, w: 12.13, h: 1.4, fontSize: 40, align: 'center', valign: 'middle', color: '111111', isTextBox: true, objectName: 'Title' });
            s.addText(L.actors.map(a => name(a.id)).join(' · '), { x: 0.6, y: 5.7, w: 12.13, h: 0.6, fontSize: 18, align: 'center', color: '444444', isTextBox: true, objectName: 'Cast' });
            walks.push([]); continue;
        }
        const background = await art.background(slide.sceneId);
        s.background = { data: uri(background, mimeOf(background)) };
        const scene = scenes.get(slide.sceneId);
        s.addNotes([scene?.setting, slide.direction && `(${slide.direction})`].filter(Boolean).join('\n'));
        const targets = [];
        for (const a of L.actors) {
            const who = name(a.id), tag = `actor-${a.i}`;
            s.addImage({ data: uri(await art.body(a.id, slide.pose, a.body.w, a.body.h)), ...box(a.body), objectName: `${tag}-body`, altText: `${who}` });
            s.addImage({ data: uri(await art.avatar(a.id)), ...box(a.portrait), objectName: `${tag}-face`, altText: `Avatar of ${who}` });
            s.addShape(pptx.ShapeType.rect, { ...box(a.portrait), fill: { color: 'FFFFFF', transparency: 100 }, line: { color: a.speaking ? 'E8A317' : '1D2430', width: a.speaking ? 3.5 : 2 }, objectName: `${tag}-frame` });
            if (slide.entering.includes(a.id)) for (const part of ['body', 'face', 'frame']) targets.push({ name: `${tag}-${part}`, dx: (a.right + 20) / W });
        }
        for (const r of L.reactions) s.addImage({ data: uri(await art.icon(r.icon)), ...box(r), objectName: `reaction ${r.icon}` });
        if (L.thought) {
            const t = L.thought;
            s.addShape(pptx.ShapeType.cloud, { x: inch(t.cx - t.w / 2), y: inch(t.cy - t.h / 2), w: inch(t.w), h: inch(t.h), fill: { color: 'FFFFFF' }, line: { color: '2B2B2B', width: 1.5 }, objectName: 'Thought bubble' });
            for (const d of t.dots) s.addShape(pptx.ShapeType.ellipse, { x: inch(d.x - d.r), y: inch(d.y - d.r), w: inch(d.r * 2), h: inch(d.r * 2), fill: { color: 'FFFFFF' }, line: { color: '2B2B2B', width: 1.5 }, objectName: 'Thought dot' });
            const picture = t.picture && await art.prop(slide.lineId);
            if (picture) {
                const meta = await sharp(picture).metadata(), scale = Math.min(t.picture.w / meta.width, t.picture.h / meta.height), w = meta.width * scale, h = meta.height * scale;
                s.addImage({ data: uri(picture, mimeOf(picture)), x: inch(t.picture.x + (t.picture.w - w) / 2), y: inch(t.picture.y + (t.picture.h - h) / 2), w: inch(w), h: inch(h), objectName: 'Thought picture' });
            }
            if (t.words) s.addText(slide.thoughtWords, { ...box(picture ? t.words : { ...t.words, y: t.cy - 24 }), fontSize: pt(t.words.size), bold: true, align: 'center', valign: 'middle', color: '1D2430', isTextBox: true, margin: 0, objectName: 'Thought words' });
        }
        const p = L.panel;
        s.addText([
            { text: p.heading, options: { fontSize: pt(p.headSize), bold: slide.kind === 'narration', breakLine: true } },
            { text: ' ', options: { fontSize: pt(p.size * 0.5), breakLine: true } },
            { text: slide.text, options: { fontSize: pt(p.size) } },
        ], { ...box(p), shape: pptx.ShapeType.roundRect, rectRadius: 0.3, fill: { color: 'FFFFFF', transparency: 3 }, line: { color: '2B2B2B', width: 1.5 }, color: '111111', valign: 'top', margin: [14, 24, 10, 24], objectName: slide.kind === 'narration' ? 'Narration' : 'Speech panel' });
        walks.push(targets);
    }
    const raw = await pptx.write({ outputType: 'nodebuffer' });
    // pptxgenjs cannot animate, so the walk-ins are written into each slide's XML: a motion path that starts with the slide.
    const zip = new AdmZip(raw);
    // Folder entries stop some cloud services (OneDrive, SharePoint) from opening the file.
    for (const entry of zip.getEntries().filter(e => e.isDirectory)) zip.deleteEntry(entry.entryName);
    walks.forEach((targets, index) => {
        if (!targets.length) return;
        const entry = `ppt/slides/slide${index + 1}.xml`, xml = zip.readAsText(entry);
        const ids = new Map([...xml.matchAll(/<p:cNvPr id="(\d+)" name="([^"]+)"/g)].map(m => [m[2], m[1]]));
        const found = targets.map(t => ({ spid: ids.get(t.name), dx: t.dx })).filter(t => t.spid);
        if (!found.length) return;
        const at = xml.lastIndexOf('</p:sld>');
        zip.updateFile(entry, Buffer.from(xml.slice(0, at) + timingXml(found) + xml.slice(at), 'utf8'));
    });
    await fs.writeFile(target, zip.toBuffer());
    return slides.length;
}

// ---------- MP4 ----------
// audioFor(slide) gives the slide's clip path or null. Silent slides hold for a few seconds; walk-ins move the arriving
// characters in from the left during the first two seconds.
async function exportMp4(script, target, { art, audioFor, duration, run, work }) {
    const slides = plan(script), chunks = []; let total = 0;
    for (const [n, slide] of slides.entries()) {
        const clip = await audioFor(slide), spoken = clip ? await duration(clip) : 0;
        const seconds = Math.max(clip ? spoken + 0.5 : slide.kind === 'title' ? 3.5 : 5, slide.entering.length ? WALK_SECONDS + 1 : 0);
        total += seconds; if (total > 1800) throw new Error('Draft videos are limited to 30 minutes.');
        const frame = path.join(work, `frame-${n}.jpg`), segment = path.join(work, `segment-${n}.mp4`), inputs = [], filters = [];
        if (slide.entering.length) {
            const L = layout(slide), dx = Math.max(...L.actors.filter(a => slide.entering.includes(a.id)).map(a => a.right + 20));
            const sprite = path.join(work, `sprite-${n}.png`);
            await fs.writeFile(frame, await slidePicture(slide, script, art, { hide: slide.entering }));
            await fs.writeFile(sprite, await slidePicture(slide, script, art, { only: slide.entering }));
            inputs.push('-loop', '1', '-framerate', '15', '-i', frame, '-loop', '1', '-framerate', '15', '-i', sprite);
            filters.push('-filter_complex', `[0:v][1:v]overlay=x='if(lt(t,${WALK_SECONDS}),-${dx}*(1-t/${WALK_SECONDS}),0)':y=0,format=yuv420p[v]`, '-map', '[v]');
        } else {
            await fs.writeFile(frame, await slidePicture(slide, script, art));
            inputs.push('-loop', '1', '-framerate', '15', '-i', frame);
            filters.push('-map', '0:v', '-pix_fmt', 'yuv420p');
        }
        const audioIndex = slide.entering.length ? 2 : 1;
        if (clip) inputs.push('-i', clip); else inputs.push('-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono');
        await run('ffmpeg', ['-nostdin', '-y', '-loglevel', 'error', '-threads', '1', '-filter_threads', '1', ...inputs, ...filters, '-map', `${audioIndex}:a`, '-af', 'apad', '-t', seconds.toFixed(2), '-r', '15', '-c:v', 'libx264', '-threads', '1', '-preset', 'ultrafast', '-c:a', 'aac', '-ar', '24000', '-ac', '1', segment], { timeout: 180000, maxBuffer: 1000000 });
        chunks.push(segment);
    }
    const list = path.join(work, 'concat.txt'); await fs.writeFile(list, chunks.map(file => `file '${file}'`).join('\n'));
    await run('ffmpeg', ['-nostdin', '-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', target], { timeout: 180000, maxBuffer: 1000000 });
}

module.exports = { RENDER, WALK_SECONDS, plan, layout, spokenText, createArt, slidePicture, exportPptx, exportMp4, hashOf, avatarSvg, backgroundSvg };
