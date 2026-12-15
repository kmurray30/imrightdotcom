import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App.jsx';
import './index.css';
// Only skin-ui.css here: each skin's own stylesheet is loaded on demand
// (see skins/skinState.js and skin-css-plugin.js).
import './skins/skin-ui.css';
import { initSkin } from './skins/skinState.js';

initSkin();

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>
);
