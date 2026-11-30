interface TagListProps {
  items: string[];
  label?: string;
}

export function TagList({ items, label }: TagListProps) {
  if (items.length === 0) return null;
  return (
    <ul aria-label={label} className="flex flex-wrap gap-2">
      {items.map((item) => (
        <li
          key={item}
          className="rounded-full border border-line bg-surface-muted px-3 py-1 text-xs font-medium text-fg-soft"
        >
          {item}
        </li>
      ))}
    </ul>
  );
}
