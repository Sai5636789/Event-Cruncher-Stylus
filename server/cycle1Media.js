const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const sharp = require('sharp');
const run = promisify(execFile);
async function duration(file) {
    const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', file], { timeout: 15000, maxBuffer: 64000 });
    const value = Number(stdout.trim());
    if (!Number.isFinite(value) || value < .05 || value > 300) throw new Error('Audio duration must be between 0.05 and 300 seconds per line.');
    return value;
}
async function imagePng(buffer) { return sharp(buffer, { limitInputPixels: 20000000 }).rotate().resize({ width: 900, height: 500, fit: 'inside', withoutEnlargement: true }).png().toBuffer(); }
module.exports = { duration, imagePng, run };
