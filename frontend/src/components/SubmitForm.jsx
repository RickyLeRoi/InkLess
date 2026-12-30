// frontend/src/components/SubmitForm.jsx

import { useState } from 'react';
import { submitMessage } from '../api.js';
import { rememberMessage } from '../storage.js';

const MAX_LENGTH = 200;

const OUTCOME_COPY = {
  approved: {
    tone: 'ok',
    text: 'Pubblicato! Il tuo messaggio è già in bacheca.'
  },
  pending: {
    tone: 'neutral',
    text: 'Ricevuto. Un umano gli darà un occhio prima di pubblicarlo: ripassa più tardi, lo stato resta salvato in questo browser.'
  },
  rejected: {
    tone: 'error',
    text: 'Questo messaggio è stato moderato. Riprova con parole diverse.'
  }
};

/**
 * 20260902 ** RG #show_the_words
 * The words the filter binned, in their dictionary spelling: "c4zz0" comes back as
 * "cazzo". The category was more discreet but left an honest author guessing at
 * which of their 200 characters was the problem, and the plain word explains itself
 * without also reporting which disguises got through the folding.
 *
 * @param {string[]} matches
 */
function quoteMatches(matches) {
  return matches.map((match) => `“${match}”`).join(', ');
}

/** @param {{ onSubmitted: () => void }} props */
export function SubmitForm({ onSubmitted }) {
  const [text, setText] = useState('');
  const [handle, setHandle] = useState('');
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState(/** @type {any} */ (null));
  const [error, setError] = useState('');

  const remaining = MAX_LENGTH - text.length;
  const tooLong = remaining < 0;
  const flagged = outcome?.moderation?.matches ?? [];

  /** @param {import('react').FormEvent} event */
  async function handleSubmit(event) {
    event.preventDefault();
    if (busy || tooLong || text.trim().length === 0) return;

    setBusy(true);
    setError('');
    setOutcome(null);

    try {
      const result = await submitMessage({ text, authorInstagram: handle });
      rememberMessage(result.id, text);
      setOutcome(result);
      setText('');
      onSubmitted();
    } catch (caught) {
      setError(
        caught.status === 429
          ? 'Hai scritto parecchio in poco tempo. Riprova fra un po’.'
          : caught.message
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={handleSubmit}>
      <div className="field">
        <label htmlFor="message">Il tuo messaggio</label>
        <textarea
          id="message"
          value={text}
          maxLength={MAX_LENGTH + 20}
          onChange={(event) => setText(event.target.value)}
          placeholder="Scrivi qualcosa che valga la carta..."
        />
        <div className="counter" data-over={tooLong}>
          {remaining} caratteri
        </div>
      </div>

      <div className="field">
        <label htmlFor="handle">Instagram (facoltativo)</label>
        <input
          id="handle"
          type="text"
          value={handle}
          onChange={(event) => setHandle(event.target.value)}
          placeholder="@iltuonome"
        />
        <div className="muted">Se lo lasci vuoto ti assegniamo un nome tipo Doe#001.</div>
      </div>

      <button type="submit" disabled={busy || tooLong || text.trim().length === 0}>
        {busy ? 'Invio...' : 'Manda in bacheca'}
      </button>

      {error ? (
        <div className="notice" data-tone="error">
          {error}
        </div>
      ) : null}

      {outcome ? (
        <div className="notice" data-tone={OUTCOME_COPY[outcome.status]?.tone ?? 'neutral'}>
          {OUTCOME_COPY[outcome.status]?.text}
          {flagged.length > 0 ? (
            <div className="muted">Segnalato: {quoteMatches(flagged)}.</div>
          ) : null}
          <div className="muted">Firmato come {outcome.author}</div>
        </div>
      ) : null}
    </form>
  );
}
