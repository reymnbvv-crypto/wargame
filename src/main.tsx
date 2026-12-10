import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { App } from './ui/App.tsx';

const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('找不到根掛載節點 #root');
}

createRoot(rootEl).render(
  <StrictMode>
    <App />
  </StrictMode>
);
