/**
 * @fileoverview React renderer bootstrap entrypoint for PatchBay.
 */

import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';

createRoot(document.getElementById('root')!).render(<App />);
