import { CalendarDays, ChevronDown } from 'lucide-react';
import { dateRanges, type DateRange } from '../lib/analyticsRange';

export default function DateRangePicker({ value, onChange, onCustom }: {
  value?: DateRange; onChange: (range: DateRange) => void; onCustom: () => void;
}) {
  return <label className="history-period">
    <CalendarDays size={16} aria-hidden />
    <span>{value === 'all' ? 'All time' : dateRanges.find(option => option.value === value)?.label ?? 'Custom dates'}</span>
    <ChevronDown size={15} aria-hidden />
    <select aria-label="Date range" value={value ?? ''} onChange={event => {
      if (event.target.value === 'custom') onCustom();
      else onChange(event.target.value as DateRange);
    }}>
      {!value && <option disabled value="">Custom dates</option>}
      {dateRanges.map(range => <option key={range.value} value={range.value}>{range.value === 'all' ? 'All time' : range.label}</option>)}
      <option value="custom">Choose dates…</option>
    </select>
  </label>;
}
