// frontend/src/main.jsx

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.jsx';
import { hashUrlForPath } from './router.js';
import './styles.css';

const returnUrl = hashUrlForPath(window.location.pathname);
if (returnUrl) window.history.replaceState(null, '', returnUrl);

const container = document.getElementById('root');
if (!container) throw new Error('Missing #root element');

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>
);
