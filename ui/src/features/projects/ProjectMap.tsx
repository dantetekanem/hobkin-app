import { Background, ConnectionLineType, Controls, Handle, Position, ReactFlow, useNodesState, type Connection, type Edge, type Node, type NodeProps } from '@xyflow/react'
import '@xyflow/react/base.css'
import { FileText } from 'lucide-react'
import { useId, useLayoutEffect, useMemo, type MouseEvent, type ReactNode } from 'react'
import { mapEdges, mapPositions, PROJECT_CARD, type ProjectMapItem, type ProjectMapLink } from './map.ts'
import './map.css'

type Props = {
  items: ProjectMapItem[]
  links: ProjectMapLink[]
  selected: string
  image: (id: string) => ReactNode
  onOpen: (id: string) => void
  onMove: (id: string, position: { x: number; y: number }) => void
  onLink: (from: string, to: string) => void
}

type AssetNode = Node<{ title: string; kind: string; art: ReactNode; open: boolean }, 'asset'>

const FIT = { padding: 0.16, maxZoom: 1.1 }
const PRO = { hideAttribution: true }
const stopPinClick = (event: MouseEvent<HTMLDivElement>) => event.stopPropagation()
const validLink = ({ source, target }: Connection | Edge) => source !== target

function AssetCard({ data: { title, kind, art, open } }: NodeProps<AssetNode>) {
  return (
    <>
      <Handle type="target" position={Position.Left} isConnectableStart={false} title="Incoming link" onClick={stopPinClick} />
      <div className="project-map-card" data-open={open || undefined}>
        <div className="project-map-preview" aria-hidden="true">
          {art ?? <FileText size={32} strokeWidth={1.2} />}
        </div>
        <div className="project-map-caption" aria-hidden="true">
          <span className="project-map-kind">{kind}</span>
          <span className="project-map-title">{title}</span>
        </div>
        <button type="button" className="project-map-open" aria-label={`Open ${title}, ${kind}`} aria-current={open || undefined} title={title} />
      </div>
      <Handle type="source" position={Position.Right} isConnectableEnd={false} title="Drag to link to another asset" onClick={stopPinClick} />
    </>
  )
}

const nodeTypes = { asset: AssetCard }

export function ProjectMap({ items, links, selected, image, onOpen, onMove, onLink }: Props) {
  const id = useId()
  const positions = useMemo(() => mapPositions(items), [items])
  const placed = useMemo<AssetNode[]>(() => items.map(({ id, title, kind }) => ({
    id,
    type: 'asset',
    position: positions.get(id)!,
    ...PROJECT_CARD,
    zIndex: id === selected ? 1 : 0,
    data: { title, kind, art: image(id), open: id === selected },
  })), [items, positions, selected, image])
  const edges = useMemo(() => mapEdges(links, new Set(positions.keys())), [links, positions])

  // React Flow owns the live drag positions. The parent persists them at drag stop.
  const [nodes, setNodes, onNodesChange] = useNodesState(placed)
  useLayoutEffect(() => setNodes(placed), [placed, setNodes])

  return (
    <div className="project-map">
      <ReactFlow<AssetNode>
        id={`project-map-${id}`}
        aria-label="Project asset map"
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        onNodesChange={onNodesChange}
        onNodeClick={(_event, { id }) => onOpen(id)}
        onNodeDragStop={(_event, { id, position }) => onMove(id, position)}
        onConnect={({ source, target }) => onLink(source, target)}
        isValidConnection={validLink}
        connectOnClick={false}
        connectionLineType={ConnectionLineType.Bezier}
        fitView
        fitViewOptions={FIT}
        minZoom={0.15}
        maxZoom={2}
        nodeDragThreshold={4}
        panOnDrag
        panOnScroll
        zoomOnScroll={false}
        zoomOnPinch
        zoomOnDoubleClick={false}
        elementsSelectable={false}
        nodesFocusable={false}
        deleteKeyCode={null}
        selectionKeyCode={null}
        proOptions={PRO}
      >
        <Background gap={20} size={1} color="var(--project-dot)" />
        <Controls orientation="horizontal" showInteractive={false} fitViewOptions={FIT} />
        {items.length === 0 && <p className="project-map-empty">No assets on the map yet.</p>}
      </ReactFlow>
    </div>
  )
}
