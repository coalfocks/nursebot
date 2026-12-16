import { useId } from 'react';
import { clinicalTagKey } from '../../lib/clinicalRoomTags';

type Props = { options: string[]; value: string; onChange: (value: string) => void };

export default function ClinicalTopicFilter({ options, value, onChange }: Props) {
  const fieldId = useId();
  return (
    <div className="min-w-40">
      <label htmlFor={fieldId} className="block text-sm font-medium text-gray-700">Filter by clinical tag</label>
      <select
        id={fieldId}
        className="mt-1 block w-full rounded-md border-gray-300 shadow-sm focus:border-blue-500 focus:ring-blue-500"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">All clinical tags</option>
        {options.map((label) => <option key={clinicalTagKey(label)} value={clinicalTagKey(label)}>{label}</option>)}
      </select>
    </div>
  );
}
