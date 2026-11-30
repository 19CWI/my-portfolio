import { Outlet } from 'react-router';
import { pages } from '../../content/pages';
import { NavigationProvider } from '../navigation/NavigationProvider';
import { Navigation } from '../navigation/Navigation';
import { ContentContainer } from './ContentContainer';
import { Footer } from './Footer';
import { Header } from './Header';

/**
 * Root layout route. Owns app-wide providers (add new ones here, e.g. a theme or store provider)
 * and the page shell: header, sticky navigation, content, footer.
 * Root inheritable styles (fonts, colors, gutters, max width) live in `src/index.css`.
 */
export function AppContainer() {
  return (
    <NavigationProvider pages={pages}>
      <div className="flex min-h-dvh flex-col bg-white text-slate-900">
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded focus:bg-slate-900 focus:px-3 focus:py-2 focus:text-white"
        >
          Skip to content
        </a>
        <Header />
        <Navigation />
        <ContentContainer>
          <Outlet />
        </ContentContainer>
        <Footer />
      </div>
    </NavigationProvider>
  );
}
