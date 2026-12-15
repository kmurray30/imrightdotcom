import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App.jsx';
import './index.css';
import './skins/tabloid.css';
import './skins/broadsheet.css';
import './skins/pop.css';
import './skins/midnight.css';
import './skins/casefile.css';
import './skins/terminal.css';
import './skins/outrun.css';
import './skins/swiss.css';
import './skins/zine.css';
import './skins/sprinkles.css';
import './skins/peerreview.css';
import './skins/gilded.css';
import './skins/notebook.css';
import './skins/dialup.css';
import './skins/redstring.css';
import './skins/redstringlite.css';
import './skins/bbs.css';
import './skins/arcade.css';
import './skins/gelpen.css';
import './skins/infomercial.css';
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
