import { Outlet } from 'react-router';
import { pages } from '../../content/pages';
import { NavigationProvider } from '../navigation/NavigationProvider';
import { Navigation } from '../navigation/Navigation';
import { useRouteFocus } from '../navigation/useRouteFocus';
import { ThemeProvider } from '../theme/ThemeProvider';
import { ContentContainer, MAIN_ID } from './ContentContainer';
import { Footer } from './Footer';
import { Header } from './Header';

/**
 * Root layout route. Owns app-wide providers (theme, navigation; add new ones here, e.g. a store)
 * and the page shell: header, sticky navigation, content, footer.
 * Root inheritable styles (fonts, color tokens, gutters, max width) live in `src/index.css`.
 */
export function AppContainer() {
  useRouteFocus(MAIN_ID);

  return (
    <ThemeProvider>
      <NavigationProvider pages={pages}>
        <div className="flex min-h-dvh flex-col bg-surface text-fg">
          <a
            href={`#${MAIN_ID}`}
            className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-fg focus:px-3 focus:py-2 focus:text-surface"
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
    </ThemeProvider>
  );
}
