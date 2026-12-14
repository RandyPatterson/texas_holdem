import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { unlockAudio } from './sound';
import './styles.css';

// Browsers allow audio only after a user gesture.
for (const event of ['pointerdown', 'keydown'] as const) window.addEventListener(event, unlockAudio, { passive: true });

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
