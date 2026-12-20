import { useCallback, useEffect, useRef, useState } from 'react';
import { ECS_API_BASE, workspaceFetch } from '../services/workspaceSession';

/**
 * Plays the German reference voice for a Speech Act line. Only one line plays at a time;
 * the generated audio is kept per text so replaying or pausing/resuming never regenerates it.
 * state: { id, status: 'loading' | 'playing' | 'paused' | 'error', error }
 */
export default function useReferenceVoice() {
  const [state, setState] = useState({ id: null, status: 'idle', error: '' });
  const audioRef = useRef(null);
  const cacheRef = useRef(new Map()); // text -> object URL
  const requestRef = useRef(0);
  const [prepared, setPrepared] = useState({}); // text -> 'ready' | 'preparing' | 'failed'
  const wantedRef = useRef('');
  const pollRef = useRef(null);
  const normalize = text => (text || '').replace(/\s+/g, ' ').trim();

  // Ask the server to generate every line ahead of time, then fetch finished audio so play is instant.
  const prepare = useCallback((texts) => {
    const lines = [...new Set((texts || []).map(normalize).filter(Boolean))].slice(0, 60);
    const signature = JSON.stringify(lines);
    if (signature === wantedRef.current) return;
    wantedRef.current = signature;
    clearTimeout(pollRef.current);
    if (!lines.length) { setPrepared({}); return; }
    const run = async () => {
      if (wantedRef.current !== signature) return;
      let next = 5000;
      try {
        const response = await workspaceFetch(`${ECS_API_BASE}/api/speech-acts/prepare`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lines }),
        });
        if (!response.ok) throw new Error('prepare failed');
        const result = await response.json();
        if (wantedRef.current !== signature) return;
        const map = {};
        result.lines.forEach((line, i) => { map[line] = result.status[i]; });
        setPrepared(map);
        for (const line of result.lines) {
          if (map[line] === 'ready' && !cacheRef.current.has(line)) {
            const audio = await workspaceFetch(`${ECS_API_BASE}/api/speech-acts/speak`, {
              method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: line }),
            });
            if (audio.status === 200) cacheRef.current.set(line, URL.createObjectURL(await audio.blob()));
          }
        }
        if (!result.status.includes('preparing')) return; // everything is ready or failed: stop polling
      } catch (_) { next = 15000; }
      pollRef.current = setTimeout(run, next);
    };
    pollRef.current = setTimeout(run, 800); // wait a moment while the student is still typing
  }, []);

  const stop = useCallback(() => {
    requestRef.current += 1; // cancels any generation in flight
    if (audioRef.current) { audioRef.current.pause(); audioRef.current = null; }
    setState({ id: null, status: 'idle', error: '' });
  }, []);

  useEffect(() => () => {
    requestRef.current += 1;
    clearTimeout(pollRef.current);
    wantedRef.current = '\u0000';
    if (audioRef.current) audioRef.current.pause();
    cacheRef.current.forEach(url => URL.revokeObjectURL(url));
  }, []);

  const toggle = useCallback(async (id, text) => {
    const line = (text || '').trim();
    if (!line) return;
    const current = audioRef.current;
    if (current && state.id === id && state.status === 'playing') { current.pause(); setState({ id, status: 'paused', error: '' }); return; }
    if (current && state.id === id && state.status === 'paused' && current.lineText === line) {
      current.play().then(() => setState({ id, status: 'playing', error: '' })).catch(() => stop()); return;
    }
    if (state.status === 'loading' && state.id === id) { stop(); return; } // second click cancels
    if (current) current.pause();
    audioRef.current = null;
    const ticket = ++requestRef.current;
    try {
      let url = cacheRef.current.get(line);
      if (!url) {
        setState({ id, status: 'loading', error: '' });
        // The server answers 202 while the line is still queued; keep asking until it is ready (or cancelled).
        let response;
        do {
          response = await workspaceFetch(`${ECS_API_BASE}/api/speech-acts/speak`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: line }),
          });
          if (response.status === 202) {
            await new Promise(resolve => setTimeout(resolve, 2000));
            if (ticket !== requestRef.current) return;
          }
        } while (response.status === 202);
        if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || 'Could not generate the voice.');
        url = URL.createObjectURL(await response.blob());
        cacheRef.current.set(line, url);
      }
      if (ticket !== requestRef.current) return;
      const audio = new Audio(url);
      audio.lineText = line;
      audio.onended = () => { if (audioRef.current === audio) { audioRef.current = null; setState({ id: null, status: 'idle', error: '' }); } };
      audio.onerror = () => setState({ id, status: 'error', error: 'Could not play this audio.' });
      audioRef.current = audio;
      await audio.play();
      if (ticket === requestRef.current) setState({ id, status: 'playing', error: '' });
    } catch (error) {
      if (ticket === requestRef.current) setState({ id, status: 'error', error: error.message });
    }
  }, [state, stop]);

  return { voice: state, toggleVoice: toggle, stopVoice: stop, prepare, prepared, normalize };
}
