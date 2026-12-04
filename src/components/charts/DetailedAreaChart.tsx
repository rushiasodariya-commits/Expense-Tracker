import { useState } from 'react';
import { Group } from '@visx/group';
import { AreaClosed, LinePath } from '@visx/shape';
import { scaleUtc, scaleLinear, scaleOrdinal } from '@visx/scale';
import { curveMonotoneX } from '@visx/curve';
import { ParentSize } from '@visx/responsive';
import { AxisBottom, AxisLeft } from '@visx/axis';
import { GridRows } from '@visx/grid';
import { LegendOrdinal } from '@visx/legend';
import { LinearGradient } from '@visx/gradient';
import { chartColors, formatCurrency } from '../../lib/utils';
import { useUIStore } from '../../stores/useUIStore';

const axisDate = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' });

export default function DetailedAreaChart({ data, keys }: { data: any[]; keys: string[] }) {
  const { currency } = useUIStore();
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);

  if (!data || data.length === 0 || keys.length === 0) {
    return <div className="text-p-text-sub text-center py-8 text-sm">No daily data available</div>;
  }

  const xAccessor = (d: any) => new Date(d.date).valueOf();

  const colorScale = scaleOrdinal<string, string>({
    domain: keys,
    range: chartColors,
  });

  return (
    <div className="flex flex-col items-center w-full">
      <div className="flex flex-wrap justify-center mb-6 mt-2 px-4 gap-x-6 gap-y-2">
        <LegendOrdinal scale={colorScale} direction="row" labelMargin="0 15px 0 0">
          {labels => (
            <div className="flex flex-row flex-wrap justify-center items-center">
              {labels.map((label, i) => (
                <div
                  key={`legend-${i}`}
                  className="flex items-center gap-2 mr-4 mb-2 cursor-pointer"
                  style={{ opacity: hoveredKey && hoveredKey !== label.text ? 0.3 : 1, transition: 'opacity 0.25s ease' }}
                  onMouseEnter={() => setHoveredKey(label.text)}
                  onMouseLeave={() => setHoveredKey(null)}
                >
                  <div className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: label.value }} />
                  <span className="text-xs font-semibold text-p-text">{label.text.replace(/^category:/, '')}</span>
                </div>
              ))}
            </div>
          )}
        </LegendOrdinal>
      </div>

      <div className="h-72 w-full">
        <ParentSize>
          {({ width, height }) => {
            if (width < 10) return null;
            
            const margin = { top: 28, right: 16, bottom: 40, left: 48 };
            const xMax = width - margin.left - margin.right;
            const yMax = height - margin.top - margin.bottom;

            const xScale = scaleUtc({
              range: [0, xMax],
              domain: [Math.min(...data.map(xAccessor)), Math.max(...data.map(xAccessor))],
            });

            const maxVal = Math.max(...data.map(d => Math.max(...keys.map(k => d[k] || 0))));
            const minVal = Math.min(0, ...data.map(d => Math.min(...keys.map(k => d[k] || 0))));
            
            const yScale = scaleLinear({
              range: [yMax, 0],
              domain: [minVal * 1.05, Math.max(1, maxVal * 1.05)],
              nice: true,
            });

            return (
              <svg width={width} height={height} className="overflow-visible">
                <Group left={margin.left} top={margin.top}>
                  {/* Grids */}
                  <GridRows scale={yScale} width={xMax} stroke="var(--color-p-outline)" strokeOpacity={0.72} />
                  
                  {/* Y Axis */}
                  <AxisLeft 
                    scale={yScale} 
                    numTicks={5} 
                    stroke="transparent"
                    tickStroke="transparent"
                    tickLabelProps={() => ({
                      fill: 'var(--color-p-text-sub)',
                      fontSize: 10,
                      textAnchor: 'end',
                      dy: '0.33em',
                      dx: '-0.5em',
                      fontFamily: 'inherit',
                      fontWeight: 500
                    })}
                    tickFormat={(val: any) => `${currency}${Math.round(val / 100).toLocaleString()}`}
                  />
                  
                  {/* Series lines and areas */}
                  {keys.map(key => {
                    const color = colorScale(key);
                    const isHovered = hoveredKey === key;
                    const isDimmed = hoveredKey !== null && !isHovered;
                    return (
                      <g
                        key={key}
                        style={{ opacity: isDimmed ? 0.15 : 1, transition: 'opacity 0.25s ease' }}
                        onMouseEnter={() => setHoveredKey(key)}
                        onMouseLeave={() => setHoveredKey(null)}
                      >
                        <LinearGradient id={`gradient-${key}`} from={color} to={color} fromOpacity={isHovered ? 0.6 : 0.4} toOpacity={0.0} />
                        <AreaClosed
                          data={data}
                          x={d => (xScale(xAccessor(d)) || 0)}
                          y={d => (yScale(d[key] || 0) || 0)}
                          y0={() => yScale(0)}
                          yScale={yScale}
                          strokeWidth={0}
                          fill={`url(#gradient-${key})`}
                          curve={curveMonotoneX}
                        />
                        <LinePath
                          data={data}
                          x={d => (xScale(xAccessor(d)) || 0)}
                          y={d => (yScale(d[key] || 0) || 0)}
                          stroke={color}
                          strokeWidth={isHovered ? 3 : 2}
                          curve={curveMonotoneX}
                          style={{ transition: 'stroke-width 0.2s ease' }}
                        />
                        {/* Data Points + hover pills (decluttered) */}
                        {(() => {
                          const pillH = 22;
                          const gap = 4; // min spacing between pills

                          // Build all dot metadata
                          const dots = data.map((d, i) => {
                            const val = d[key] || 0;
                            if (val === 0) return null;
                            const cx = xScale(xAccessor(d)) || 0;
                            const cy = yScale(val) || 0;
                            const label = formatCurrency(Math.round(val), currency);
                            const pillW = Math.max(label.length * 7.5 + 16, 56);

                            // Clamp horizontally within [0, xMax - pillW]
                            const rawPx = cx - pillW / 2;
                            const px = Math.max(0, Math.min(rawPx, xMax - pillW));

                            // Vertical placement: 8px above dot, or below dot if near top edge
                            let py = cy - pillH - 8;
                            if (py < -margin.top + 4) {
                              py = cy + 10;
                            }

                            return { d, i, val, cx, cy, label, pillW, pillH, px, py };
                          });

                          // Greedy declutter: priority = highest value first
                          const accepted: { x: number; y: number; w: number; h: number }[] = [];
                          const visiblePills = new Set<number>();

                          if (isHovered) {
                            const sorted = [...dots]
                              .map((dot, origIdx) => ({ dot, origIdx }))
                              .filter(x => x.dot !== null)
                              .sort((a, b) => (b.dot!.val - a.dot!.val));

                            for (const { dot } of sorted) {
                              if (!dot) continue;
                              const overlaps = accepted.some(a =>
                                dot.px < a.x + a.w + gap &&
                                dot.px + dot.pillW + gap > a.x &&
                                dot.py < a.y + a.h + gap &&
                                dot.py + dot.pillH + gap > a.y
                              );
                              if (!overlaps) {
                                accepted.push({ x: dot.px, y: dot.py, w: dot.pillW, h: dot.pillH });
                                visiblePills.add(dot.i);
                              }
                            }
                          }

                          return dots.map(dot => {
                            if (!dot) return null;
                            const { i, cx, cy, label, pillW, px, py } = dot;
                            const showPill = isHovered && visiblePills.has(i);
                            return (
                              <g key={`${key}-dot-${i}`}>
                                <circle
                                  cx={cx}
                                  cy={cy}
                                  r={isHovered ? 4 : 3}
                                  fill={color}
                                  stroke="var(--color-p-surface)"
                                  strokeWidth={1.5}
                                  style={{ transition: 'r 0.2s ease' }}
                                />
                                {showPill && (
                                  <g className="pointer-events-none">
                                    <rect
                                      x={px}
                                      y={py}
                                      width={pillW}
                                      height={pillH}
                                      rx={6}
                                      ry={6}
                                      fill="var(--color-p-surface)"
                                      stroke={color}
                                      strokeWidth={1}
                                    />
                                    <text
                                      x={px + pillW / 2}
                                      y={py + pillH / 2}
                                      textAnchor="middle"
                                      dominantBaseline="middle"
                                      fill="var(--color-p-text)"
                                      fontSize={10}
                                      fontWeight="700"
                                    >
                                      {label}
                                    </text>
                                  </g>
                                )}
                              </g>
                            );
                          });
                        })()}
                      </g>
                    );
                  })}

                  {/* X Axis */}
                  <AxisBottom 
                    top={yMax} 
                    scale={xScale} 
                    numTicks={width < 350 ? 4 : 5}
                    stroke="transparent"
                    tickStroke="transparent"
                    tickFormat={(val: any) => axisDate.format(new Date(val))}
                    tickLabelProps={(_val: any, index: number, ticks: any[]) => {
                      const isFirst = index === 0;
                      const isLast = index === ticks.length - 1;
                      return {
                        fill: 'var(--color-p-text-sub)',
                        fontSize: 10,
                        textAnchor: isFirst ? 'start' : isLast ? 'end' : 'middle',
                        dx: isFirst ? '-0.5em' : isLast ? '0.5em' : '0',
                        dy: '0.5em',
                        fontFamily: 'inherit',
                        fontWeight: 500
                      };
                    }}
                  />
                </Group>
              </svg>
            );
          }}
        </ParentSize>
      </div>
    </div>
  );
}
