import { Treemap, hierarchy, treemapSquarify } from '@visx/hierarchy';
import { ParentSize } from '@visx/responsive';
import { formatCurrency } from '../../lib/utils';
import { useUIStore } from '../../stores/useUIStore';
import { labelColor, type ChartCategory } from './categoryColors';

interface TreeNode {
  item?: ChartCategory;
  children?: TreeNode[];
}

export default function TreemapChart({ data, active, toggle, hover }: {
  data: ChartCategory[]; active?: ChartCategory; toggle: (id: string) => void; hover: (id: string | null) => void;
}) {
  const currency = useUIStore(state => state.currency);
  const root = hierarchy<TreeNode>({ children: data.map(item => ({ item })) }).sum(node => node.item?.total ?? 0);
  return <>
    <div className="spend-map" aria-hidden="true">
      <ParentSize>
        {({ width, height }) => width < 10 ? null : <Treemap<TreeNode> root={root} size={[width, height]} tile={treemapSquarify} paddingInner={3} round>
          {tree => tree.leaves().map(node => {
            const item = node.data.item!;
            const w = node.x1 - node.x0;
            const h = node.y1 - node.y0;
            return <div className="spend-map-tile" key={item.id}
              onPointerEnter={e => { if (e.pointerType === 'mouse') hover(item.id); }} onPointerLeave={() => hover(null)}
              onClick={() => toggle(item.id)}
              style={{ left: node.x0, top: node.y0, width: w, height: h, color: labelColor(item.color),
                background: item.color, opacity: active && active.id !== item.id ? .35 : 1 }}>
              {w >= 60 && h >= 28 && <strong>{item.name}</strong>}
              {w >= 65 && h >= 46 && <span>{formatCurrency(item.total, currency, true)}</span>}
            </div>;
          })}
        </Treemap>}
      </ParentSize>
    </div>
    <p className="phase-muted map-readout" role="status">{active
      ? active.name + ' · ' + formatCurrency(active.total, currency)
      : 'Select a category on the map or in the list.'}</p>
  </>;
}
