import { useMemo, useState } from 'react';
import { Pie } from '@visx/shape';
import { Group } from '@visx/group';
import { scaleOrdinal } from '@visx/scale';
import { ParentSize } from '@visx/responsive';
import { formatCurrency, chartColors } from '../../lib/utils';
import { useUIStore } from '../../stores/useUIStore';
import { Tag } from 'lucide-react';
import { getCategoryIcon } from '../../lib/constants';

export default function AnnotatedDonutChart({ data }: { data: any[] }) {
  const { currency } = useUIStore();
  const [hoveredCategory, setHoveredCategory] = useState<string | null>(null);
  const total = useMemo(() => data.reduce((acc, curr) => acc + curr.total, 0), [data]);

  if (!data || data.length === 0) {
    return <div className="text-p-text-sub text-center py-8 text-sm">No categorical data available</div>;
  }

  const keys = data.map(d => d.category);
  const colorScale = scaleOrdinal<string, string>({
    domain: keys,
    range: chartColors,
  });

  const getPct = (val: number) => {
    if (!total || total === 0) return '0';
    return ((val / total) * 100).toFixed(1);
  };

  const hoveredData = hoveredCategory ? data.find(d => d.category === hoveredCategory) : null;
  const displayedAmount = hoveredData ? hoveredData.total : total;
  const displayedTitle = hoveredCategory ?? 'Total Expense';
  const displayedPct = hoveredData ? getPct(hoveredData.total) : null;

  return (
    <div className="flex flex-col w-full">
      {/* ── Donut Chart ── */}
      <div className="h-60 w-full relative">
        <ParentSize>
          {({ width, height }) => {
            if (width < 10) return null;

            const margin = { top: 8, right: 8, bottom: 8, left: 8 };
            const innerWidth = width - margin.left - margin.right;
            const innerHeight = height - margin.top - margin.bottom;
            const radius = Math.min(innerWidth, innerHeight) / 2;
            const centerY = height / 2;
            const centerX = width / 2;
            const donutThickness = Math.max(24, Math.min(32, radius * 0.28));
            const innerRadius = Math.max(30, radius - donutThickness);

            return (
              <svg width={width} height={height} className="overflow-visible">
                <Group top={centerY} left={centerX}>
                  <Pie
                    data={data}
                    pieValue={d => d.total}
                    outerRadius={radius}
                    innerRadius={innerRadius}
                    padAngle={0.035}
                    cornerRadius={5}
                  >
                    {pie => {
                      return pie.arcs.map((arc, index) => {
                        const { category } = arc.data;
                        const [centroidX, centroidY] = pie.path.centroid(arc);
                        const isHovered = hoveredCategory === category;
                        const isDimmed = hoveredCategory !== null && !isHovered;

                        return (
                          <g
                            key={`pie-arc-${index}`}
                            style={{
                              opacity: isDimmed ? 0.3 : 1,
                              transition: 'opacity 0.25s ease',
                              cursor: 'pointer',
                            }}
                            onMouseEnter={() => setHoveredCategory(category)}
                            onMouseLeave={() => setHoveredCategory(null)}
                            onClick={() => setHoveredCategory(prev => prev === category ? null : category)}
                          >
                            <path
                              d={pie.path(arc) || ''}
                              fill={colorScale(category)}
                              style={{
                                transform: isHovered ? 'scale(1.05)' : 'scale(1)',
                                transformOrigin: `${centroidX}px ${centroidY}px`,
                                transition: 'transform 0.2s cubic-bezier(0.34, 1.56, 0.64, 1)',
                              }}
                            />
                          </g>
                        );
                      });
                    }}
                  </Pie>

                  {/* ── Center Text ── */}
                  <text
                    textAnchor="middle"
                    dy="-0.6em"
                    fontSize={11}
                    fill="#9CA3AF"
                    fontWeight="600"
                    letterSpacing={0.5}
                    className="uppercase select-none pointer-events-none"
                  >
                    {displayedTitle.length > 14 ? displayedTitle.slice(0, 12) + '…' : displayedTitle}
                    {displayedPct ? ` (${displayedPct}%)` : ''}
                  </text>
                  <text
                    textAnchor="middle"
                    dy="0.8em"
                    fontSize={22}
                    fill="#f0eeff"
                    fontWeight="800"
                    className="mono-num select-none pointer-events-none tracking-tight"
                  >
                    {formatCurrency(Math.round(displayedAmount), currency)}
                  </text>
                </Group>
              </svg>
            );
          }}
        </ParentSize>
      </div>

      {/* ── Category Breakdown Legend ── */}
      <div className="flex flex-col gap-1.5 pt-4 mt-2 border-t border-p-outline">
        {data.map((d: any) => {
          const isHovered = hoveredCategory === d.category;
          const isDimmed = hoveredCategory !== null && !isHovered;
          const pct = getPct(d.total);
          const IconComponent = getCategoryIcon(d.icon) ?? Tag;

          return (
            <div
              key={d.category}
              onMouseEnter={() => setHoveredCategory(d.category)}
              onMouseLeave={() => setHoveredCategory(null)}
              onClick={() => setHoveredCategory(prev => prev === d.category ? null : d.category)}
              className={`flex items-center justify-between p-2 rounded-xl transition-all cursor-pointer ${
                isHovered
                  ? 'bg-white/[0.08] ring-1 ring-p-outline shadow-sm'
                  : isDimmed
                    ? 'opacity-40 hover:opacity-80'
                    : 'hover:bg-white/[0.04]'
              }`}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <span
                  className="w-2.5 h-2.5 rounded-full flex-shrink-0"
                  style={{ backgroundColor: colorScale(d.category) }}
                />
                <IconComponent size={14} className="text-p-text-sub flex-shrink-0" />
                <span className="text-xs font-semibold text-p-text truncate">
                  {d.category}
                </span>
                <span className="text-[10px] font-medium mono-num text-p-text-dim bg-white/[0.04] px-1.5 py-0.5 rounded-md border border-p-outline/40 flex-shrink-0">
                  {pct}%
                </span>
              </div>
              <span className="mono-num font-semibold text-xs text-p-text flex-shrink-0 ml-2">
                {formatCurrency(d.total, currency)}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
