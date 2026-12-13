import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App.jsx';
import './index.css';
import './skins/tabloid.css';
import './skins/broadsheet.css';
import './skins/pop.css';
import './skins/midnight.css';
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
