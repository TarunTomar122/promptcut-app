import React from 'react';
import { X } from 'lucide-react';
import { studioHost, workspaceOrigin } from '@/lib/host';
import { useT } from '@/i18n';
import { LIBRARY_RAIL, PANE_GAP, type LibraryDock } from '@/lib/workspaces';
import type { DockRect } from '@/lib/workspace-dock';
import styles from './WorkspaceLibraryPane.module.css';

/** The library keeps its original UI. Layout tools belong to the workspace editor, never to this panel. */
export function WorkspaceLibraryPane({ open, dock, side, rect, children, free = false, onResize, coverRef, covered = false, coverTitle, onUncover }: {
  /** what is drawn in the library's stead, said over it beside the way back (none: it has a head and a close of its own) */
  coverTitle?: string;
  open: boolean; dock: LibraryDock; rect: DockRect; children: React.ReactNode; free?: boolean;
  /** The pane's place for a block drawn in the library's stead (shell/arrangement: the edit's inspector in a short
   *  window), whether one is there now, and the way back to the library. */
  coverRef?: (el: HTMLDivElement | null) => void; covered?: boolean; onUncover?: () => void;
  /** in the chat's column: the side of the window it is on (its line is toward the work) */
  side?: 'left' | 'right';
  onResize: (size: { assetsWidth?: number; libraryHeight?: number }) => void;
}) {
  const t=useT();
  const [visited,setVisited]=React.useState(open);
  React.useEffect(()=>{if(open)setVisited(true);},[open]);
  const drag=React.useRef<{x:number;y:number;size:number}|null>(null);
  /* docked at the bottom, or above the chat (`top`, sized from its foot): a height; beside the work: a width */
  /* beside the work the pane is the library's rail and its drawer (lib/workspaces LIBRARY_RAIL): the width a person gives is the drawer's */
  const railed=dock==='left'||dock==='right';
  const bottom=dock==='bottom',top=dock==='top',tall=bottom||top,size=tall?rect.height:rect.width-(railed?LIBRARY_RAIL:0);
  const set=(size:number)=>onResize(tall?{libraryHeight:Math.max(160,size)}:{assetsWidth:Math.max(220,size)});
  /* in a browser the panes begin a gap under the top bar (the app's bar is on the ground itself) */
  const root=!studioHost?.conversations && rect.top === workspaceOrigin().top;
  return <aside hidden={!open} inert={!open} data-workspace-library={dock} data-side={side} data-workspace-root={root ? '' : undefined} aria-label={t('layout.assets')} className={styles.pane} data-railed={railed?'':undefined}
    style={root?{...rect,top:rect.top+PANE_GAP,height:Math.max(0,rect.height-PANE_GAP)}:rect}>
    {/* covered, the drawer is put away by the library itself where it has a rail (the rail stays in use); else whole */}
    <div className={styles.content} inert={covered&&!railed} style={covered&&!railed?{visibility:'hidden'}:undefined}>{open||visited?children:null}</div>
    {coverRef?<div className={styles.cover} hidden={!covered} data-library-cover="" style={railed?{left:LIBRARY_RAIL}:undefined}>
      {coverTitle?<div className={styles.coverHead}>
        <span className={styles.coverTitle} data-library-cover-title="">{coverTitle}</span>
        <button type="button" className={styles.back} onClick={onUncover} data-library-back="" aria-label={t('layout.backToLibrary')} title={t('layout.backToLibrary')}><X size={14} aria-hidden/></button>
      </div>:null}
      <div ref={coverRef} className={styles.coverBody}/>
    </div>:null}
    {!free&&dock!=='chat'?<div role="separator" aria-label={t('layout.resizeLibrary')} aria-orientation={tall?'horizontal':'vertical'} aria-valuenow={Math.round(size)} tabIndex={0}
      className={`workspace-resize-handle ${styles.seam} ${bottom?styles.top:top?styles.bottom:dock==='right'?styles.left:styles.right}`}
      onPointerDown={event=>{if(event.button!==0)return;event.preventDefault();event.currentTarget.setPointerCapture(event.pointerId);drag.current={x:event.clientX,y:event.clientY,size};}}
      onPointerMove={event=>{const start=drag.current;if(start)set(start.size+(bottom?start.y-event.clientY:top?event.clientY-start.y:dock==='right'?start.x-event.clientX:event.clientX-start.x));}}
      onPointerUp={()=>{drag.current=null;}} onPointerCancel={()=>{if(drag.current)set(drag.current.size);drag.current=null;}}
      onDoubleClick={()=>set(tall?280:320)}
      onKeyDown={event=>{const grow=event.key===(bottom?'ArrowUp':top?'ArrowDown':dock==='right'?'ArrowLeft':'ArrowRight'),shrink=event.key===(bottom?'ArrowDown':top?'ArrowUp':dock==='right'?'ArrowRight':'ArrowLeft');if(!grow&&!shrink)return;event.preventDefault();set(size+(grow?1:-1)*(event.shiftKey?48:16));}}/>:null}
  </aside>;
}
