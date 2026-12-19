const multer = require('multer');
const MB = 1024 * 1024;
const PROFILES = {
    files: { fileSize: 10 * MB, total: 25 * MB, files: 10, fields: 8 },
    navigator: { fileSize: 10 * MB, total: 15 * MB, files: 5, fields: 8 },
    audio: { fileSize: 20 * MB, total: 40 * MB, files: 2, fields: 16 },
    corpus: { fileSize: 10 * MB, total: 10 * MB, files: 1, fields: 4 },
};
function createBoundedUpload(profile, overrides = {}) {
    const config = { ...PROFILES[profile], ...overrides };
    if (!config.fileSize || !config.total) throw new Error('Unknown upload profile');
    const message = `Upload up to ${config.files} file(s), ${config.fileSize / MB} MB per file and ${config.total / MB} MB combined.`;
    const storage = {
        _handleFile(req, file, callback) {
            let chunks = [], size = 0, done = false;
            const finish = (error, result) => {
                if (done) return; done = true;
                req.removeListener('aborted', interrupted);
                if (error) { chunks = []; error.uploadMessage = message; }
                callback(error, result);
            };
            const interrupted = () => finish(new Error('Upload interrupted. Please try again.'));
            req.once('aborted', interrupted);
            file.stream.on('data', chunk => {
                if (done) return;
                req.uploadBytes = (req.uploadBytes || 0) + chunk.length;
                size += chunk.length;
                if (req.uploadBytes > config.total || size > config.fileSize) {
                    finish(new multer.MulterError('LIMIT_FILE_SIZE', file.fieldname)); return;
                }
                chunks.push(chunk);
            });
            file.stream.on('error', error => finish(error));
            file.stream.on('end', () => {
                if (!done) { const buffer = Buffer.concat(chunks); chunks = []; finish(null, { buffer, size }); }
            });
        },
        _removeFile(req, file, callback) { delete file.buffer; callback(null); },
    };
    const parser = multer({ storage, limits: { fileSize: config.fileSize, files: config.files,
        fields: config.fields, parts: config.files + config.fields, fieldSize: 64 * 1024, fieldNameSize: 100, headerPairs: 100 },
        ...(profile === 'audio' ? { fileFilter(req, file, callback) {
            if (!/^(audio\/(webm|ogg|wav|x-wav|mpeg|mp4|aac|x-m4a)|video\/webm)$/.test(file.mimetype)) {
                const error = new Error('Upload an audio recording in WebM, WAV, MP3, MP4, AAC, or Ogg format.'); error.status = 415; return callback(error);
            }
            callback(null, true);
        } } : {}) });
    const wrap = middleware => (req, res, next) => {
        const declared = Number(req.headers['content-length']);
        if (Number.isFinite(declared) && declared > config.total + config.fields * 65536 + MB) return res.status(413).json({ error: message });
        middleware(req, res, error => { if (error) error.uploadMessage = message; next(error); });
    };
    return { single: field => wrap(parser.single(field)), array: (field, count) => wrap(parser.array(field, Math.min(count, config.files))),
        fields: fields => wrap(parser.fields(fields)), any: () => wrap(parser.any()) };
}
module.exports = { createBoundedUpload, PROFILES };
