import { createBrowserRouter } from 'react-router';
import { mount } from './mount';
import { routes } from './router';
import './index.css';

mount(document.getElementById('root')!, createBrowserRouter(routes));
