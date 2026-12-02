import { useEffect, useState } from 'react';
import { CloseIcon, RotateIcon, SpeakerIcon } from './Icons';

// Full-screen, large-print view of one translation, to hold up for the other
// person. "Flip" turns it upside down for someone sitting across the table.
export default function ShowOverlay({ message, language, onSpeak, onClose }) {
  const [flipped, setFlipped] = useState(false);

  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-label="Translation shown large">
      <div className={`overlay-text${flipped ? ' flipped' : ''}`} lang={language.speech} dir={language.rtl ? 'rtl' : 'auto'}>
        {message.translation}
      </div>
      <div className="overlay-actions">
        <button type="button" className="round" onClick={() => setFlipped((f) => !f)} aria-label="Flip upside down">
          <RotateIcon />
        </button>
        <button type="button" className="round" onClick={onSpeak} aria-label="Play out loud">
          <SpeakerIcon />
        </button>
        <button type="button" className="round" onClick={onClose} aria-label="Close" autoFocus>
          <CloseIcon />
        </button>
      </div>
    </div>
  );
}
