import React, { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import appConfig from './config/appConfig';
import './TDPLandingPage.css';

/**
 * True Digital Poiesis — Landing Page
 *
 * Serves as the unified entry point for:
 *   - Event Cruncher Stylus (ECS)  →  appConfig.ECS_URL
 *   - Grammar Cruncher (GC)        →  appConfig.GC_URL
 *
 * Design: full-page Creation of Adam watermark background,
 * two image cards, hover arrow animation, keyboard accessible.
 */
// Grammar Cruncher sends signed-out visitors here and asks to come back. Only Grammar Cruncher's own address
// is accepted, so this page can never be used to redirect someone to another site.
// When Grammar Cruncher shares this address (production, under /grammar/), only paths below it are accepted.
export function safeReturnUrl(next, gcUrl = appConfig.GC_URL) {
  try {
    const target = new URL(next), allowed = new URL(gcUrl, window.location.origin);
    if (!['http:', 'https:'].includes(target.protocol) || target.origin !== allowed.origin) return null;
    const base = allowed.pathname.endsWith('/') ? allowed.pathname : allowed.pathname + '/';
    return base === '/' || target.pathname === base.slice(0, -1) || target.pathname.startsWith(base) ? target.toString() : null;
  } catch (_) { return null; }
}

const TDPLandingPage = () => {
  const navigate = useNavigate();
  const { t } = useTranslation();

  useEffect(() => {
    const back = safeReturnUrl(new URLSearchParams(window.location.search).get('next'));
    if (back) window.location.replace(back);
  }, []);

  const handleECSClick = () => {
    if (/^https?:/.test(appConfig.ECS_URL)) window.location.href = appConfig.ECS_URL;
    else navigate(appConfig.ECS_URL);
  };

  const handleGCClick = () => {
    window.location.href = appConfig.GC_URL;
  };

  const handleKeyDown = (e, action) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      action();
    }
  };

  return (
    <div className="tdp-page">
      {/* Background watermark — inline style required for CRA public/ assets */}
      <div
        className="tdp-bg"
        style={{ backgroundImage: `url(${process.env.PUBLIC_URL}/tdp-assets/tdp-background.jpg)` }}
        aria-hidden="true"
      />

      <main className="tdp-content">
        {/* ── Heading ── */}
        <h1 className="tdp-heading">True Digital Poiesis</h1>

        {/* ── Application Cards ── */}
        <div className="tdp-cards" role="list">

          {/* GC Card (Left) */}
          <div
            className="tdp-card"
            role="listitem"
            tabIndex={0}
            aria-label="Open Grammar Cruncher"
            onClick={handleGCClick}
            onKeyDown={(e) => handleKeyDown(e, handleGCClick)}
          >
            <div className="tdp-card-image-wrap">
              <img
                src="/tdp-assets/gc-logo.png"
                alt="Grammar Cruncher logo — G and calendar C"
                className="tdp-card-image"
                draggable={false}
              />
            </div>
            <div className="tdp-card-footer">
              <span className="tdp-card-label">Grammar Cruncher</span>
              <span className="tdp-arrow" aria-hidden="true">→</span>
            </div>
          </div>

          {/* ECS Card (Right) */}
          <div
            className="tdp-card"
            role="listitem"
            tabIndex={0}
            aria-label="Open Event Cruncher Stylus"
            onClick={handleECSClick}
            onKeyDown={(e) => handleKeyDown(e, handleECSClick)}
          >
            <div className="tdp-card-image-wrap">
              <img
                src="/tdp-assets/ecs-logo.svg"
                alt="Event Cruncher Stylus geometric polyhedron logo"
                className="tdp-card-image"
                draggable={false}
              />
            </div>
            <div className="tdp-card-footer">
              <span className="tdp-card-label">Event Cruncher Stylus</span>
              <span className="tdp-arrow" aria-hidden="true">→</span>
            </div>
          </div>

        </div>
      </main>

      {/* ── Footer / Copyright ── */}
      <footer className="footer-bar">
        <div className="footer-left">
          {t('footer_left', { defaultValue: '© University of Florida, True Digital Poiesis' })}
        </div>
        <div className="footer-right">
          {t('footer_right', { defaultValue: 'Authored by: Dulick, Hasty, Law, Maxwell, Pope' })}
        </div>
      </footer>
    </div>
  );
};

export default TDPLandingPage;
