import React, { useEffect, useRef, useState } from 'react';

export default function CorpusPreview({ file, onClose }) {
  const source = `/api/admin/project-settings/corpus/${file.id}/preview`;
  const isText = file.mime.startsWith('text/') || file.mime.includes('wordprocessingml') || file.mime === 'application/pdf';
  const [content, setContent] = useState(null);
  const [error, setError] = useState('');
  const heading = useRef(null);
  const preview = useRef(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    preview.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
    if (!isText) return;
    const controller = new AbortController();
    fetch(source, { signal: controller.signal }).then(async response => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not load the preview.');
      if (!controller.signal.aborted) setContent(data);
    }).catch(reason => { if (!controller.signal.aborted) setError(reason.message); });
    return () => controller.abort();
  }, [source, isText]);
  return <section ref={preview} id="hood-corpus-preview" className="hood-corpus-preview" aria-label={`Preview of ${file.name}`}>
    <div className="hood-card-head">
      <div><span className="hood-section-label">File preview</span><h3 ref={heading} tabIndex={-1}>{file.name}</h3></div>
      <button type="button" onClick={onClose} aria-label="Close file preview">Close</button>
    </div>
    {error ? <p role="alert">{error} <a href={`/api/admin/project-settings/corpus/${file.id}`}>Download original</a></p>
      : isText ? content ? <>
        {content.truncated && <p className="hood-help">Showing the first 200,000 characters. Download the original to view the full document.</p>}
        <pre className="hood-corpus-preview-text" tabIndex={0} aria-label="Document text">{content.text || 'This document has no extractable text. Download the original to view scanned or image-only pages.'}</pre>
      </> : <p role="status">Loading document…</p>
        : file.mime.startsWith('image/') ? <img className="hood-corpus-preview-image" src={source} alt={file.name}
          onError={() => setError('Could not display this image.')} />
          : file.mime.startsWith('video/') ? <video className="hood-corpus-preview-video" src={source} controls preload="metadata"
            onError={() => setError('This browser cannot play this video format.')}>
            Your browser does not support this video. Download the original to view it.
          </video>
            : <p className="hood-help">Download the original to view this file format.</p>}

  </section>;
}
