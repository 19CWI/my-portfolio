import type { ElementType, ReactNode } from 'react';
import { cn } from '../../lib/cn';

interface CardProps {
  as?: ElementType;
  title?: ReactNode;
  subtitle?: ReactNode;
  /** Right-aligned header content, e.g. a date range. */
  meta?: ReactNode;
  footer?: ReactNode;
  className?: string;
  children?: ReactNode;
}

export function Card({
  as: Tag = 'article',
  title,
  subtitle,
  meta,
  footer,
  className,
  children,
}: CardProps) {
  return (
    <Tag className={cn('rounded-xl border border-slate-200 bg-white p-6 shadow-sm', className)}>
      {(title || meta) && (
        <div className="mb-4 flex flex-col gap-1 sm:flex-row sm:items-start sm:justify-between">
          <div>
            {title && <h3 className="text-lg font-semibold">{title}</h3>}
            {subtitle && <p className="text-slate-600">{subtitle}</p>}
          </div>
          {meta && <div className="text-sm whitespace-nowrap text-slate-500">{meta}</div>}
        </div>
      )}
      {children}
      {footer && <div className="mt-4 border-t border-slate-100 pt-4">{footer}</div>}
    </Tag>
  );
}
