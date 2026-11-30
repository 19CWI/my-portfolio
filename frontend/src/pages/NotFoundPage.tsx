import { Link } from 'react-router';

export function NotFoundPage() {
  return (
    <div className="py-20 text-center">
      <title>Page not found</title>
      <h1 className="text-3xl font-semibold tracking-tight">Page not found</h1>
      <p className="mt-2 text-fg-muted">The page you are looking for doesn&apos;t exist.</p>
      <Link
        to="/about"
        className="mt-6 inline-block font-medium text-accent underline underline-offset-4 hover:text-accent-hover"
      >
        Go home
      </Link>
    </div>
  );
}
