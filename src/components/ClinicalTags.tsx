export function ClinicalTags({ labels, className = '' }: { labels: string[]; className?: string }) {
  if (!labels.length) return null;
  return (
    <ul aria-label="Clinical tags" className={`flex flex-wrap gap-1.5 ${className}`}>
      {labels.map((label) => (
        <li key={label} className="rounded-full border border-teal-200 bg-teal-50 px-2.5 py-0.5 text-sm text-teal-900">{label}</li>
      ))}
    </ul>
  );
}
