import { Mp3Encoder } from './lame';

/**
 * mp3Converter.js
 *
 * Genuine MPEG-1 Layer III (MP3) encoder for browser-recorded audio.
 * - Decodes any browser-recorded format (WebM/Opus, OGG, WAV, MP4/AAC) to PCM
 *   via native Web Audio API decodeAudioData.
 * - Encodes PCM samples into genuine MP3 audio frames using LAME at 128 kbps.
 * - Produces authentic audio/mpeg Blobs with standard MPEG sync headers.
 */
export async function convertBlobToMp3(audioBlob, onProgress) {
  if (!audioBlob) {
    throw new Error('No audio blob provided for MP3 conversion.');
  }

  // 1. Decode compressed audio into raw PCM AudioBuffer
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) {
    throw new Error('Web Audio API is not supported in this browser.');
  }

  const audioCtx = new AudioContextClass();
  let audioBuffer;
  try {
    const arrayBuffer = await audioBlob.arrayBuffer();
    audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);
  } finally {
    if (audioCtx.close) {
      audioCtx.close().catch(() => {});
    }
  }

  const numChannels = audioBuffer.numberOfChannels;
  const sampleRate = audioBuffer.sampleRate;
  const length = audioBuffer.length;

  if (onProgress) onProgress(20);

  // 2. Convert Float32Array channel samples to 16-bit signed PCM (Int16Array)
  const leftFloat = audioBuffer.getChannelData(0);
  const rightFloat = numChannels > 1 ? audioBuffer.getChannelData(1) : null;

  const floatToInt16 = (float32) => {
    const int16 = new Int16Array(float32.length);
    for (let i = 0; i < float32.length; i++) {
      const s = Math.max(-1, Math.min(1, float32[i]));
      int16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return int16;
  };

  const leftPcm = floatToInt16(leftFloat);
  const rightPcm = rightFloat ? floatToInt16(rightFloat) : leftPcm;

  if (onProgress) onProgress(40);

  // 3. Encode PCM to authentic MP3 frames using LAME
  const channels = numChannels > 1 ? 2 : 1;
  const kbps = 128;
  const encoder = new Mp3Encoder(channels, sampleRate, kbps);
  const mp3Chunks = [];

  const sampleBlockSize = 1152;
  for (let i = 0; i < length; i += sampleBlockSize) {
    const leftChunk = leftPcm.subarray(i, i + sampleBlockSize);
    let chunkBuf;
    if (channels === 2) {
      const rightChunk = rightPcm.subarray(i, i + sampleBlockSize);
      chunkBuf = encoder.encodeBuffer(leftChunk, rightChunk);
    } else {
      chunkBuf = encoder.encodeBuffer(leftChunk);
    }

    if (chunkBuf && chunkBuf.length > 0) {
      mp3Chunks.push(chunkBuf);
    }

    if (onProgress && length > 0) {
      const pct = 40 + Math.round((i / length) * 55);
      onProgress(pct);
    }
  }

  // Flush encoder
  const flushBuf = encoder.flush();
  if (flushBuf && flushBuf.length > 0) {
    mp3Chunks.push(flushBuf);
  }

  if (onProgress) onProgress(100);

  // 4. Return valid MP3 Blob
  return new Blob(mp3Chunks, { type: 'audio/mpeg' });
}

