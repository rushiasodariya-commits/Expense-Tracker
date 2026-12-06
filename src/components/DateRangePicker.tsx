import { dateRanges, type DateRange } from '../lib/analyticsRange';

export default function DateRangePicker({ value, onChange }: { value?: DateRange; onChange: (range: DateRange) => void }) {
  return <div className="date-range-picker" role="group" aria-label="Date range">
    {dateRanges.map(range => <button type="button" key={range.value} className="phase-chip"
      aria-pressed={value === range.value} onClick={() => onChange(range.value)}>{range.label}</button>)}
  </div>;
}
