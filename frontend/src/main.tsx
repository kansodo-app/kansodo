import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { initializeAuth } from './shared/auth';
import App from './app/App';
import './app/styles.css';

const root = createRoot(document.getElementById('root')!);
root.render(
  <main className="boot-screen">
    <p role="status">Making a little room…</p>
  </main>,
);

initializeAuth()
  .then(() =>
    root.render(
      <StrictMode>
        <App />
      </StrictMode>,
    ),
  )
  .catch(() =>
    root.render(
      <main className="boot-screen">
        <h1>We couldn’t connect to the sign-in service.</h1>
        <p>Check your connection.</p>
        <button className="button primary" onClick={() => window.location.reload()}>
          Try again
        </button>
      </main>,
    ),
  );
