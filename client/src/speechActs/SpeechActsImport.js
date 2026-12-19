import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { transferToken, whatWorkspacePath } from './transfer';
import { importSpeechActs } from './importRequest';

export default function SpeechActsImport() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const token = transferToken(window.location.hash);
  const [message, setMessage] = useState(t('speechActs.importing'));
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!token) {
      setFailed(true);
      setMessage(t('speechActs.invalidLink'));
      return;
    }

    let cancelled = false;
    importSpeechActs(token)
      .then(() => {
        if (!cancelled) navigate(whatWorkspacePath, { replace: true });
      })
      .catch((error) => {
        if (!cancelled) {
          setFailed(true);
          setMessage(error.message);
        }
      });

    return () => { cancelled = true; };
  }, [navigate, t, token]);

  return (
    <main className="speech-acts-import-page">
      <section className="speech-acts-import-card" aria-live="polite">
        <h1>{t('speechActs.title')}</h1>
        <p>{message}</p>
        {failed && <Link to="/levels/cosmos">{t('open_ecs_button')}</Link>}
      </section>
    </main>
  );
}
