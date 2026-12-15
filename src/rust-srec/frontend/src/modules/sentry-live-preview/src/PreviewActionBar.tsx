import { useMemo } from 'react';
import { BellOff, BellPlus, Play, Square } from 'lucide-react';
import { resolveLabels, type LivePreviewLabels } from './labels';
import './live-preview.css';

export interface PreviewActionBarProps {
  streamerName?: string;
  monitored: boolean;
  recording: boolean;
  busy?: boolean;
  labels?: Partial<LivePreviewLabels>;
  onAddToMonitoring: () => void;
  onRemoveFromMonitoring: () => void;
  onStartRecording: () => void;
  onStopRecording: () => void;
  className?: string;
}

/**
 * Preview action bar: add an unmonitored room to monitoring, or control the
 * matched monitored streamer (start/stop recording, remove from monitoring).
 */
export function PreviewActionBar({
  streamerName,
  monitored,
  recording,
  busy = false,
  labels: labelOverrides,
  onAddToMonitoring,
  onRemoveFromMonitoring,
  onStartRecording,
  onStopRecording,
  className,
}: PreviewActionBarProps) {
  const labels = useMemo(() => resolveLabels(labelOverrides), [labelOverrides]);

  if (!monitored) {
    return (
      <div className={`slp-action-bar${className ? ` ${className}` : ''}`}>
        <button
          type="button"
          className="slp-btn"
          disabled={busy}
          onClick={onAddToMonitoring}
        >
          <BellPlus className="slp-icon" aria-hidden="true" />
          {labels.addToMonitoring}
        </button>
      </div>
    );
  }

  return (
    <div className={`slp-action-bar${className ? ` ${className}` : ''}`}>
      <span className="slp-monitor-text">
        {labels.monitoring}
        {streamerName ? ` · ${streamerName}` : ''}
      </span>
      {recording && (
        <span className="slp-badge-recording">{labels.recording}</span>
      )}
      <div className="slp-action-spacer" />
      {recording ? (
        <button
          type="button"
          className="slp-btn"
          disabled={busy}
          onClick={onStopRecording}
        >
          <Square className="slp-icon" aria-hidden="true" />
          {labels.stopRecording}
        </button>
      ) : (
        <button
          type="button"
          className="slp-btn"
          disabled={busy}
          onClick={onStartRecording}
        >
          <Play className="slp-icon" aria-hidden="true" />
          {labels.startRecording}
        </button>
      )}
      <button
        type="button"
        className="slp-btn slp-btn-ghost"
        disabled={busy}
        onClick={onRemoveFromMonitoring}
      >
        <BellOff className="slp-icon" aria-hidden="true" />
        {labels.unmonitor}
      </button>
    </div>
  );
}
