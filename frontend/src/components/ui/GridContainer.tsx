import type { ElementType, ReactNode } from 'react';
import { cn } from '../../lib/cn';

/** Maximum column count; the grid collapses to fewer columns on smaller screens. */
type GridColumns = 1 | 2 | 3 | 4;

// Full class names (not interpolated) so Tailwind can detect them.
const COLUMN_CLASSES: Record<GridColumns, string> = {
  1: 'grid-cols-1',
  2: 'grid-cols-1 sm:grid-cols-2',
  3: 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3',
  4: 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-4',
};

interface GridContainerProps {
  as?: ElementType;
  columns?: GridColumns;
  className?: string;
  children?: ReactNode;
}

/** Responsive grid of equal-width items (e.g. cards). Rows stretch so items in a row match height. */
export function GridContainer({
  as: Tag = 'div',
  columns = 3,
  className,
  children,
}: GridContainerProps) {
  return <Tag className={cn('grid gap-4', COLUMN_CLASSES[columns], className)}>{children}</Tag>;
}
