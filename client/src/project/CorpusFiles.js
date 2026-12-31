import { courseHeaders } from './courseScope';
import React, { useEffect, useState } from 'react';
import CorpusPreview from './CorpusPreview';
const endpoint = '/api/admin/project-settings/corpus';

export default function CorpusFiles({ courseName = '', disabled, selected, onSelect, onError }) {
  const [files, setFiles] = useState([]);
  const [previewFile, setPreviewFile] = useState(null);
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState('');
  const [loadError, setLoadError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setLoadError('');
    fetch(endpoint, { signal: controller.signal, headers: courseHeaders() }).then(async response => {
      if (!response.ok) throw new Error('Could not load corpus files.');
      const data = await response.json();
      if (!controller.signal.aborted) setFiles(data.files || []);
    }).catch(error => { if (!controller.signal.aborted) setLoadError(error.message); });
    return () => controller.abort();
  }, [attempt]);
  const upload = async event => {
    const input = event.target;
    const file = input.files[0];
    if (!file) return;
    setWorking(true);
    setMessage('');
    try {
      if (file.size > 10 * 1024 * 1024) throw new Error('Choose a file no larger than 10 MB.');
      const body = new FormData();
      body.append('file', file);
      const response = await fetch(endpoint, { method: 'POST', body, headers: courseHeaders() });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not upload the file.');
      setFiles(current => [...current, data.file]);
      setPreviewFile(data.file);
      if (selected.length < 6) onSelect([...selected, data.file.id]);
      setMessage('Corpus file stored. Select it below to use it for generation.');
    } catch (error) { onError(error.message); }
    finally { setWorking(false); input.value = ''; }
  };
  const remove = async file => {
    if (!window.confirm(`Remove ${file.name} from the corpus files?`)) return;
    setWorking(true);
    try {
      const response = await fetch(`${endpoint}/${file.id}`, { method: 'DELETE' });
      if (!response.ok) throw new Error('Could not remove the file.');
      setFiles(current => current.filter(item => item.id !== file.id));
      onSelect(selected.filter(id => id !== file.id));
      if (previewFile?.id === file.id) setPreviewFile(null);
      setMessage('Corpus file removed.');
    } catch (error) { onError(error.message); }
    finally { setWorking(false); }
  };
  return <details className="hood-corpus-files">
    <summary>Corpus files <span>{files.length ? `(${files.length})` : ''}</span></summary>
    {/* Each course has its own files: say whose these are, so a file of another course is not taken for deleted. */}
    <p className="hood-corpus-owner">{courseName
      ? <>Reference files for <strong>{courseName}</strong>. The Spin and the answer check of its drafts read all of them.</>
      : <>Reference files for the <strong>default set</strong>, used by drafts with no course. A course's own files are listed when you choose that course above.</>}</p>
    <p className="hood-help">Upload documents, images, or videos up to 10 MB each. Select up to six files for generation. Files are stored when uploaded.</p>
    <label className="hood-file-input">Add a corpus file
      <input type="file" disabled={disabled || working} onChange={upload}
        accept=".txt,.csv,.pdf,.docx,.png,.jpg,.jpeg,.webp,.mp4,.webm,.mov" />
    </label>
    <p className="hood-help">Documents supply text; images supply visual context. Describe the intended topic or scene in the corpus text, or select a supporting document, so image relevance can be checked. For video, add a transcript or description to the corpus text. Use up to three images of 5 MB each per generation.</p>
    {loadError && <p role="alert">{loadError} <button type="button" onClick={() => setAttempt(value => value + 1)}>Reload files</button></p>}
    <ul className="hood-file-list">{files.map(file => <li key={file.id}>
      <label className="hood-toggle"><input type="checkbox" checked={selected.includes(file.id)}
        disabled={disabled || working || (!selected.includes(file.id) && selected.length >= 6)}
        onChange={event => onSelect(event.target.checked ? [...selected, file.id] : selected.filter(id => id !== file.id))} />
        <span>{file.name}<small>{Math.max(1, Math.round(file.size / 1024))} KB</small></span>
      </label>
      <div className="hood-file-actions"><button type="button" disabled={working}
        aria-expanded={previewFile?.id === file.id} aria-controls="hood-corpus-preview"
        onClick={() => setPreviewFile(current => current?.id === file.id ? null : file)}>
        {previewFile?.id === file.id ? 'Hide preview' : 'View'}</button><a href={`${endpoint}/${file.id}`}>Download</a>
        <button type="button" disabled={disabled || working} onClick={() => remove(file)}>Remove</button></div>
    </li>)}</ul>
    {previewFile && <CorpusPreview key={previewFile.id} file={previewFile} onClose={() => setPreviewFile(null)} />}
    <span role="status" className="hood-help">{working ? 'Updating corpus files…' : message}</span>
  </details>;
}
