const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const sharp = require('sharp');
const PptxGenJS = require('pptxgenjs');
const run = promisify(execFile);
const { linesOf } = require('./cycle1Model');
const escape = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
function wrap(value, width = 70) {
    const lines = [];
    for (const paragraph of String(value).split('\n')) {
        let line = '';
        for (const token of paragraph.split(/\s+/).filter(Boolean)) {
            // Also split a single unbroken word, so it cannot overflow a slide.
            for (let offset = 0; offset < token.length; offset += width) {
                const word = token.slice(offset, offset + width);
                if ((line + ' ' + word).trim().length > width) { lines.push(line); line = ''; }
                line = (line + ' ' + word).trim();
            }
        }
        lines.push(line);
    }
    return lines;
}
function pages(script) {
    const names = new Map(script.cast.map(s => [s.id, s.name]));
    return script.scenes.flatMap(scene => {
        const result = []; let rows = scene.setting ? wrap('Setting: ' + scene.setting, 74).map(text => ({ text, direction: true, lineId: null })) : [];
        const finish = () => { if (rows.length) { result.push({ scene, rows, page: result.length + 1 }); rows = []; } };
        for (const line of scene.lines) {
            const pieces = [...(line.stageDirection ? wrap('[' + line.stageDirection + ']', 74).map(text => ({ text, direction: true, lineId: line.id })) : []), ...wrap(names.get(line.speakerId) + ': ' + line.text, 74).map(text => ({ text, lineId: line.id }))];
            for (const row of pieces) { if (rows.length >= 13) finish(); rows.push(row); }
            rows.push({ text: '', lineId: line.id });
        }
        finish(); return result;
    });
}
async function duration(file) {
    const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', file], { timeout: 15000, maxBuffer: 64000 });
    const value = Number(stdout.trim());
    if (!Number.isFinite(value) || value < .05 || value > 300) throw new Error('Audio duration must be between 0.05 and 300 seconds per line.');
    return value;
}
async function imagePng(buffer) { return sharp(buffer, { limitInputPixels: 20000000 }).rotate().resize({ width: 900, height: 500, fit: 'inside', withoutEnlargement: true }).png().toBuffer(); }
async function exportPptx(script, version, target, imageFor) {
    const pptx = new PptxGenJS(); pptx.layout = 'LAYOUT_WIDE'; pptx.author = 'True Digital Poiesis'; pptx.subject = `Cycle 1 draft · version ${version}`; pptx.title = script.title; pptx.lang = 'de-DE';
    const title = pptx.addSlide(); title.background = { color: 'F4F7FA' };
    title.addText(script.title, { x: .7, y: 1.1, w: 12, h: 2.0, fontSize: 30, bold: true, color: '17324D', breakLine: false });
    title.addText(`Cycle 1 · Draft version ${version}\n\n${script.cast.map(s => s.name).join(' · ')}`, { x: .7, y: 3.5, w: 12, h: 1.6, fontSize: 20, color: '334155' });
    for (const page of pages(script)) {
        const slide = pptx.addSlide(); const image = page.scene.imageIds[0] ? await imageFor(page.scene.imageIds[0]) : null;
        slide.addText(`${page.scene.order}. ${page.scene.title} · ${page.page}`, { x: .5, y: .3, w: 12.3, h: .9, fontSize: 19, bold: true, color: '17324D' });
        slide.addNotes(page.scene.setting);
        const width = image ? 7.9 : 12.3;
        if (image) { const dims = await sharp(image).metadata(); const scale = Math.min(4 / dims.width, 3 / dims.height); const w = dims.width * scale, h = dims.height * scale; slide.addImage({ data: 'image/png;base64,' + image.toString('base64'), x: 8.8 + (4 - w) / 2, y: 1.7 + (3 - h) / 2, w, h }); }
        page.rows.forEach((row, index) => slide.addText(row.text || ' ', { x: .5, y: 1.7 + index * .35, w: width, h: .34, fontSize: image ? 13 : 17, italic: !!row.direction, color: row.direction ? '64748B' : '172033', margin: 0, breakLine: false }));
        slide.addText(`TDP · Cycle 1 · Version ${version}`, { x: .5, y: 7.05, w: 12, h: .2, fontSize: 10, color: '64748B' });
    }
    await pptx.writeFile({ fileName: target });
}
async function exportMp4(script, version, target, clips, imageFor, work) {
    const frames = pages(script); const chunks = []; let total = 0;
    for (const line of linesOf(script)) {
        const clip = clips.get(line.id); if (!clip) throw new Error('Missing current audio for line ' + line.id);
        const length = await duration(clip); total += length; if (total > 1800) throw new Error('Draft videos are limited to 30 minutes.');
        const related = frames.filter(page => page.rows.some(row => row.lineId === line.id));
        for (const [part, page] of related.entries()) {
            const image = page.scene.imageIds[0] ? await imageFor(page.scene.imageIds[0]) : null;
            const scaledRows = page.rows.map((row, index) => `<text x="50" y="${174 + index * 34}" font-size="${image ? 17 : 23}" fill="${row.direction ? '#64748b' : row.lineId === line.id ? '#14587a' : '#172033'}"${row.lineId === line.id ? ' font-weight="bold"' : ''}>${escape(row.text)}</text>`).join('');
            const header = wrap(page.scene.title, 74).slice(0, 3).map((text, i) => `<text x="50" y="${40 + i * 32}" font-size="26" fill="#17324d">${escape(text)}</text>`).join('');
            const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="1280" height="720"><rect width="1280" height="720" fill="white"/><g font-family="DejaVu Sans">${header}${scaledRows}<text x="50" y="695" font-size="14" fill="#64748b">Cycle 1 · Draft version ${version} · Draft narration</text></g>${image ? `<image x="865" y="170" width="360" height="270" xlink:href="data:image/png;base64,${image.toString('base64')}"/>` : ''}</svg>`;
            const n = chunks.length, png = path.join(work, `frame-${n}.png`), segment = path.join(work, `segment-${n}.mp4`);
            await sharp(Buffer.from(svg)).png().toFile(png);
            const segmentLength = length / related.length;
            await run('ffmpeg', ['-nostdin', '-y', '-loglevel', 'error', '-threads', '1', '-filter_threads', '1', '-loop', '1', '-framerate', '15', '-i', png, '-ss', String(part * segmentLength), '-i', clip, '-t', String(segmentLength), '-c:v', 'libx264', '-threads', '1', '-preset', 'ultrafast', '-tune', 'stillimage', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ar', '24000', '-ac', '1', '-shortest', segment], { timeout: 120000, maxBuffer: 1000000 });
            chunks.push(segment);
        }
    }
    const list = path.join(work, 'concat.txt'); await fs.writeFile(list, chunks.map(file => `file '${file}'`).join('\n'));
    await run('ffmpeg', ['-nostdin', '-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', target], { timeout: 120000, maxBuffer: 1000000 });
}
module.exports = { pages, duration, imagePng, exportPptx, exportMp4 };
