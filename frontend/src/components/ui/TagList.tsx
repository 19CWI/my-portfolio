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
          className="rounded-full bg-slate-100 px-3 py-1 text-xs font-medium text-slate-700"
        >
          {item}
        </li>
      ))}
    </ul>
  );
}
