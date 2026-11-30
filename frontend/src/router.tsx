import { Navigate, type RouteObject } from 'react-router';
import { AppContainer } from './components/layout/AppContainer';
import { AboutPage } from './pages/AboutPage';
import { ContactPage } from './pages/ContactPage';
import { ExperiencePage } from './pages/ExperiencePage';
import { NotFoundPage } from './pages/NotFoundPage';
import { ProjectsPage } from './pages/ProjectsPage';

/**
 * Route table. Page paths must stay in sync with `content/pages.ts` (navigation).
 * Deep links (e.g. /experience#company-a) work in production because a CloudFront Function
 * rewrites extension-less paths to /index.html (see infra/lib/constructs/static-site.ts).
 */
export const routes: RouteObject[] = [
  {
    path: '/',
    Component: AppContainer,
    children: [
      { index: true, element: <Navigate to="/about" replace /> },
      { path: 'about', Component: AboutPage },
      { path: 'experience', Component: ExperiencePage },
      { path: 'projects', Component: ProjectsPage },
      { path: 'contact', Component: ContactPage },
      { path: '*', Component: NotFoundPage },
    ],
  },
];
