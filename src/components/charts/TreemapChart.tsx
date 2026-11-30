import { useMemo, useState } from 'react';
import { Treemap, hierarchy, treemapSquarify } from '@visx/hierarchy';
import { ParentSize } from '@visx/responsive';
import { chartColors } from '../../lib/utils';
import { formatCurrency } from '../../lib/utils';
import { useUIStore } from '../../stores/useUIStore';

interface TreeNode {
  name: string;
  amount?: number;
  children?: TreeNode[];
}

export default function TreemapChart({ data }: { data: any[] }) {
  const { currency } = useUIStore();
  const [hoveredCategory, setHoveredCategory] = useState<string | null>(null);

  const rootNode = useMemo(() => {
    return {
      name: 'root',
      children: data.map(d => ({
        name: d.category,
        amount: d.total / 100 // convert to normal currency for relative sizing
      }))
    };
  }, [data]);

  if (!data || data.length === 0) {
    return <div className="text-p-text-sub text-center py-8 text-sm">No data available</div>;
  }

  return (
    <div className="h-[280px] w-full mt-2">
      <ParentSize>
        {({ width, height }) => {
          if (width < 10) return null;
          
          const pack = hierarchy<TreeNode>(rootNode)
            .sum(d => d.amount || 0)
            .sort((a, b) => (b.value || 0) - (a.value || 0));
            
          return (
            <svg width={width} height={height} className="overflow-visible">
              <Treemap<TreeNode>
                root={pack}
                size={[width, height]}
                tile={treemapSquarify}
                paddingInner={8}
                paddingOuter={0}
                round
              >
                {treemap => (
                  <g>
                    {treemap.descendants().reverse().map((node, i) => {
                      if (node.depth === 0) return null; // skip root
                      
                      const nodeWidth = node.x1 - node.x0;
                      const nodeHeight = node.y1 - node.y0;
                      const category = node.data.name;
                      
                      const catIndex = data.findIndex(d => d.category === category);
                      const color = chartColors[Math.max(0, catIndex) % chartColors.length];

                      const isHovered = hoveredCategory === category;
                      const isDimmed = hoveredCategory !== null && !isHovered;
                      const isSmall = nodeWidth < 60 || nodeHeight < 40;

                      return (
                        <g
                          key={`node-${i}`}
                          transform={`translate(${node.x0},${node.y0})`}
                          style={{ opacity: isDimmed ? 0.2 : 1, transition: 'opacity 0.25s ease', cursor: 'pointer' }}
                          onMouseEnter={() => setHoveredCategory(category)}
                          onMouseLeave={() => setHoveredCategory(null)}
                        >
                          <rect
                            width={nodeWidth}
                            height={nodeHeight}
                            fill={color}
                            rx={12}
                            ry={12}
                            style={{
                              filter: isHovered ? 'brightness(1.2)' : 'none',
                              transition: 'filter 0.2s ease',
                            }}
                          />

                          {/* Large tile: label + amount inside */}
                          {!isSmall && (
                            <text
                              x={nodeWidth / 2}
                              y={nodeHeight / 2}
                              textAnchor="middle"
                              dominantBaseline="middle"
                              fill="#ffffff"
                              stroke="rgba(0,0,0,0.45)"
                              strokeWidth={3}
                              paintOrder="stroke fill"
                              className="font-bold text-xs"
                            >
                              {category}
                              <tspan x={nodeWidth / 2} dy="1.4em" className="font-medium text-[10px] opacity-90">
                                {formatCurrency(Math.round((node.data.amount || 0) * 100), currency)}
                              </tspan>
                            </text>
                          )}

                          {/* Small tile: show pill badge on hover */}
                          {isSmall && isHovered && (() => {
                            const label = `${category}: ${formatCurrency(Math.round((node.data.amount || 0) * 100), currency)}`;
                            const pillW = Math.max(label.length * 6.5 + 16, 72);
                            const pillH = 22;
                            // Center pill over tile, then clamp so it stays inside the SVG
                            const rawX = nodeWidth / 2 - pillW / 2;
                            const clampedX = Math.min(
                              Math.max(rawX, -node.x0),           // don't go left of SVG edge
                              width - node.x0 - pillW             // don't go right of SVG edge
                            );
                            return (
                              <>
                                <rect
                                  x={clampedX}
                                  y={-pillH - 6}
                                  width={pillW}
                                  height={pillH}
                                  rx={6}
                                  ry={6}
                                  fill="rgba(15,15,25,0.88)"
                                />
                                <text
                                  x={clampedX + pillW / 2}
                                  y={-pillH / 2 - 6}
                                  textAnchor="middle"
                                  dominantBaseline="middle"
                                  fill="#f0eeff"
                                  fontSize={10}
                                  fontWeight="700"
                                >
                                  {label}
                                </text>
                              </>
                            );
                          })()}
                        </g>
                      );
                    })}
                  </g>
                )}
              </Treemap>
            </svg>
          );
        }}
      </ParentSize>
    </div>
  );
}
