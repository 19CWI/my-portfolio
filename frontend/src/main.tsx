import { createBrowserRouter } from 'react-router';
import { mount } from './mount';
import { routes } from './router';
import './index.css';

// Browser entry. Prerendering builds src/entry-server.tsx instead (`vite build --ssr`).

mount(document.getElementById('root')!, createBrowserRouter(routes));
