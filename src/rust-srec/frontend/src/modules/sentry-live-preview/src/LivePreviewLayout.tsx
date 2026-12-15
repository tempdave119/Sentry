import { useMemo, useState, type ReactNode } from 'react';
import { PanelRightOpen } from 'lucide-react';
import { resolveLabels, type LivePreviewLabels } from './labels';
import './live-preview.css';

export interface LivePreviewLayoutProps {
  /** Video/player node; the package only provides the frame. */
  video: ReactNode;
  /** Render the danmu panel when open; call `hide` to collapse it into the rail. */
  danmu: (controls: { hide: () => void }) => ReactNode;
  /** Action bar (see PreviewActionBar) rendered above the split. */
  toolbar?: ReactNode;
  defaultDanmuOpen?: boolean;
  onDanmuOpenChange?: (open: boolean) => void;
  labels?: Partial<LivePreviewLabels>;
  className?: string;
}

/**
 * Left video + right danmu layout. The danmu column collapses into a narrow
 * side rail that reopens on click; on narrow screens (under 768px) the split
 * stacks vertically. Data fetching and playback stay in the host.
 */
export function LivePreviewLayout({
  video,
  danmu,
  toolbar,
  defaultDanmuOpen = true,
  onDanmuOpenChange,
  labels: labelOverrides,
  className,
}: LivePreviewLayoutProps) {
  const labels = useMemo(() => resolveLabels(labelOverrides), [labelOverrides]);
  const [open, setOpen] = useState(defaultDanmuOpen);

  const changeOpen = (next: boolean) => {
    setOpen(next);
    onDanmuOpenChange?.(next);
  };

  return (
    <div className={`slp-root slp-preview${className ? ` ${className}` : ''}`}>
      {toolbar && <div className="slp-toolbar">{toolbar}</div>}
      <div className={`slp-grid${open ? '' : ' slp-grid-collapsed'}`}>
        <div className="slp-video">{video}</div>
        {open ? (
          <div className="slp-danmu">
            {danmu({ hide: () => changeOpen(false) })}
          </div>
        ) : (
          <button
            type="button"
            className="slp-rail"
            onClick={() => changeOpen(true)}
            aria-label={labels.showDanmuSidebar}
            title={labels.showDanmuSidebar}
          >
            <PanelRightOpen className="slp-icon" aria-hidden="true" />
            <span className="slp-rail-label">{labels.liveDanmu}</span>
          </button>
        )}
      </div>
    </div>
  );
}
