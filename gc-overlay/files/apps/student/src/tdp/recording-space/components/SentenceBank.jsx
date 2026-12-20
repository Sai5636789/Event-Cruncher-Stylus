import React, { useEffect, useRef, useState } from 'react';
import { useEditorResize } from '../hooks/useEditorResize';
import { appendSentences, loadSavedSentences, searchSentences, subscribeSavedSentences } from '../services/savedSentences';

export default function SentenceBank({ text = '', onUpdateText }) {
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [sentences, setSentences] = useState(loadSavedSentences);
  const [selected, setSelected] = useState([]);
  const [message, setMessage] = useState('');
  const searchButton = useRef(null);
  const { height, textareaRef, resizeHandleProps } = useEditorResize({
    storageKey: 'tdp_sentence_bank_height', defaultHeight: 220, minHeight: 120, maxHeight: 600,
  });
  useEffect(() => subscribeSavedSentences(() => setSentences(loadSavedSentences())), []);
  const closeSearch = () => {
    setSearchOpen(false);
    setSelected([]);
    setQuery('');
    if (searchButton.current) searchButton.current.focus();
  };
  const addSelected = () => {
    const result = appendSentences(text, sentences.filter(item => selected.includes(item.id)));
    if (result.addedCount) onUpdateText(result.text);
    setMessage(result.addedCount ? `Added ${result.addedCount} ${result.addedCount === 1 ? 'sentence' : 'sentences'} to Sentence Bank.` : 'Selected sentences are already in Sentence Bank.');
    closeSearch();
  };
  const results = searchSentences(sentences, query);
  return <div className="tdp-recording-panel tdp-recording-sb-panel">
    <div className="tdp-recording-panel-header tdp-sb-header">
      <h3 className="tdp-recording-panel-title">Sentence Bank</h3>
      <button ref={searchButton} type="button" className="tdp-sb-search-toggle"
        aria-expanded={searchOpen} aria-controls="tdp-sentence-search"
        onClick={() => {
          if (searchOpen) closeSearch();
          else { setSentences(loadSavedSentences()); setSearchOpen(true); setMessage(''); }
        }}>{searchOpen ? 'Close search' : 'Search saved sentences'}</button>
    </div>
    <div className="tdp-recording-editor-wrapper">
      {searchOpen ? <section id="tdp-sentence-search" className="tdp-sb-search" style={{ height: `${height}px` }}
        aria-label="Search saved Grammar Cruncher sentences" onKeyDown={event => { if (event.key === 'Escape') closeSearch(); }}>
        <input type="search" autoFocus value={query} onChange={event => setQuery(event.target.value)}
          aria-label="Search by sentence or assignment" placeholder="Search sentences or assignments…" />
        <div className="tdp-sb-results" aria-label="Saved sentences">
          {!sentences.length ? <p className="tdp-sb-search-empty">No saved sentences yet. Build a sentence in Grammar Cruncher and choose <strong>Save sentence</strong>.</p>
            : !results.length ? <p className="tdp-sb-search-empty">No matches. Try another word.</p>
              : results.map(item => <label className={`tdp-sb-result${selected.includes(item.id) ? ' is-selected' : ''}`} key={item.id}>
                <input type="checkbox" checked={selected.includes(item.id)} onChange={event => setSelected(event.target.checked
                  ? [...selected, item.id] : selected.filter(id => id !== item.id))} />
                <span><span className="tdp-sb-result-text">{item.text}</span>
                  {item.assignment && <span className="tdp-sb-result-source">{item.assignment}</span>}</span>
              </label>)}
        </div>
        <div className="tdp-sb-search-footer">
          <span>{selected.length ? `${selected.length} selected` : `${results.length} saved ${results.length === 1 ? 'sentence' : 'sentences'}`}</span>
          <button type="button" disabled={!selected.length} onClick={addSelected}>Add to Sentence Bank</button>
        </div>
      </section> : <textarea ref={textareaRef} className="tdp-recording-ruled-textarea"
        style={{ height: `${height}px` }} value={text} onChange={event => { onUpdateText(event.target.value); setMessage(''); }}
        placeholder="Type, paste, or search saved German sentences…" aria-label="Sentence Bank ruled notebook text editor" spellCheck="false" />}
      <div className="tdp-recording-editor-resize-handle" title="Drag to resize Sentence Bank • Use Up/Down arrow keys"
        aria-label="Resize Sentence Bank height" {...resizeHandleProps}>
        <div className="tdp-recording-editor-resize-grip" />
      </div>
    </div>
    <p className="tdp-sb-status" role="status">{message || 'Saved sentences belong to this workspace.'}</p>
  </div>;
}
