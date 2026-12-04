import { useState } from 'react';
import { Group } from '@visx/group';
import { BarGroup } from '@visx/shape';
import { AxisBottom, AxisLeft } from '@visx/axis';
import { scaleBand, scaleLinear, scaleOrdinal } from '@visx/scale';
import { ParentSize } from '@visx/responsive';
import { chartColors, formatCurrency } from '../../lib/utils';
import { LegendOrdinal } from '@visx/legend';
import { useUIStore } from '../../stores/useUIStore';

export default function BarGroupChart({ data, keys }: { data: any[]; keys: string[] }) {
  const { currency } = useUIStore();
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);

  if (!data || data.length === 0 || keys.length === 0) {
    return <div className="text-p-text-sub text-center py-8 text-sm">No weekly data available</div>;
  }

  // Scales
  const x0Scale = scaleBand<string>({
    domain: data.map(d => d.week),
    padding: 0.2,
  });
  
  const x1Scale = scaleBand<string>({
    domain: keys,
    padding: 0.1,
  });
  
  const maxVal = Math.max(...data.map(d => Math.max(...keys.map(k => d[k] || 0))));
  const minVal = Math.min(0, ...data.map(d => Math.min(...keys.map(k => d[k] || 0))));
  const yScale = scaleLinear<number>({
    domain: [minVal * 1.05, Math.max(1, maxVal * 1.05)],
    nice: true,
  });
  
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

      <div className="h-64 w-full">
        <ParentSize>
          {({ width, height }) => {
            if (width < 10) return null;
            
            const margin = { top: 28, right: 16, bottom: 40, left: 48 };
            const xMax = width - margin.left - margin.right;
            const yMax = height - margin.top - margin.bottom;

            x0Scale.rangeRound([0, xMax]);
            x1Scale.rangeRound([0, x0Scale.bandwidth()]);
            yScale.range([yMax, 0]);

            // Sample ticks if there are too many weeks to avoid overlap
            const maxTicks = Math.max(2, Math.floor(xMax / 55));
            let tickValues: string[] | undefined = undefined;
            if (data.length > maxTicks) {
              const step = Math.ceil(data.length / maxTicks);
              tickValues = data
                .filter((_, i) => i % step === 0 || i === data.length - 1)
                .map(d => d.week);

              if (tickValues.length >= 2) {
                const lastIdx = data.findIndex(d => d.week === tickValues![tickValues!.length - 1]);
                const prevIdx = data.findIndex(d => d.week === tickValues![tickValues!.length - 2]);
                if (lastIdx - prevIdx < Math.floor(step * 0.7)) {
                  tickValues.splice(tickValues.length - 2, 1);
                }
              }
            }

            return (
              <svg width={width} height={height} className="overflow-visible">
                <Group left={margin.left} top={margin.top}>
                  {/* Y Axis with clean transparent lines */}
                  <AxisLeft 
                    scale={yScale} 
                    numTicks={6} 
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
                  
                  {/* Bars */}
                  <BarGroup
                    data={data}
                    keys={keys}
                    height={yMax}
                    x0={d => d.week}
                    x0Scale={x0Scale}
                    x1Scale={x1Scale}
                    yScale={yScale}
                    color={colorScale}
                  >
                    {barGroups =>
                      barGroups.map(barGroup => (
                        <Group key={`bar-group-${barGroup.index}-${barGroup.x0}`} left={barGroup.x0}>
                          {barGroup.bars.map(bar => {
                            const isHovered = hoveredKey === bar.key;
                            const isDimmed = hoveredKey !== null && !isHovered;
                            const label = formatCurrency(Math.round(bar.value), currency);
                            const y = Math.min(yScale(0), yScale(bar.value));
                            const barHeight = Math.abs(yScale(0) - yScale(bar.value));
                            const pillW = Math.max(label.length * 7.5 + 16, 56);
                            const pillH = 22;

                            // Clamp pill horizontally to ensure it stays fully within [0, xMax]
                            const barCenterInChart = barGroup.x0 + bar.x + bar.width / 2;
                            const rawChartX = barCenterInChart - pillW / 2;
                            const clampedChartX = Math.max(0, Math.min(rawChartX, xMax - pillW));
                            const localPillX = clampedChartX - barGroup.x0;
                            const localPillCenterX = localPillX + pillW / 2;

                            // Vertical placement: 6px above bar, clamped inside SVG top margin
                            let pillY = y - pillH - 6;
                            if (pillY < -margin.top + 4) {
                              pillY = barHeight >= pillH + 12 ? y + 6 : -margin.top + 4;
                            }
                            const pillCenterY = pillY + pillH / 2;

                            return (
                              <g
                                key={`bar-group-bar-${barGroup.index}-${bar.index}-${bar.value}-${bar.key}`}
                                onMouseEnter={() => setHoveredKey(bar.key)}
                                onMouseLeave={() => setHoveredKey(null)}
                              >
                                <rect
                                  x={bar.x}
                                  y={y}
                                  width={bar.width}
                                  height={barHeight}
                                  fill={bar.color}
                                  rx={4}
                                  style={{
                                    opacity: isDimmed ? 0.2 : 1,
                                    filter: isHovered ? 'brightness(1.25)' : 'none',
                                    transition: 'opacity 0.25s ease, filter 0.2s ease',
                                    cursor: 'pointer',
                                  }}
                                />
                                {isHovered && bar.value !== 0 && (
                                  <g className="pointer-events-none">
                                    <rect
                                      x={localPillX}
                                      y={pillY}
                                      width={pillW}
                                      height={pillH}
                                      rx={6}
                                      ry={6}
                                      fill="var(--color-p-surface)"
                                      stroke={bar.color}
                                      strokeWidth={1}
                                    />
                                    <text
                                      x={localPillCenterX}
                                      y={pillCenterY}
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
                          })}
                        </Group>
                      ))
                    }
                  </BarGroup>
                  
                  {/* X Axis */}
                  <AxisBottom 
                    top={yMax} 
                    scale={x0Scale} 
                    tickValues={tickValues}
                    stroke="transparent"
                    tickStroke="transparent"
                    tickFormat={(val: any) => {
                      const d = data.find(item => item.week === val);
                      if (d?.label) return d.label;
                      if (typeof val === 'string' && val.includes('-') && !val.includes(' ')) {
                        return val.split('-')[0];
                      }
                      return String(val);
                    }}
                    tickLabelProps={() => ({
                      fill: 'var(--color-p-text-sub)',
                      fontSize: 10,
                      textAnchor: 'middle',
                      dy: '0.5em',
                      fontFamily: 'inherit',
                      fontWeight: 500
                    })}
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
