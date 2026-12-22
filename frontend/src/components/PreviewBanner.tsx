import { showPreviewBanner } from "../lib/previewBanner";

/** "Preview: read-only" on every build that cannot write to Redis. Renders nothing in production. */
export default function PreviewBanner() {
  if (!showPreviewBanner()) return null;
  return (
    <div className="preview-banner" role="status">
      Preview: read-only
    </div>
  );
}
