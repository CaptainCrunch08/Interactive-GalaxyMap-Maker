import { useEffect, useState } from "react";
import {
  galaxyThumbnailDataUrl,
  galaxyThumbnailFingerprint,
  readCachedThumbnail,
} from "../../lib/galaxyThumbnail";
import type { Campaign } from "../../types/campaign";

export function GalaxyThumbnail({
  scope,
  mapId,
  campaign,
}: {
  scope: string;
  mapId: string;
  campaign: Campaign;
}) {
  const fingerprint = galaxyThumbnailFingerprint(campaign);
  const [src, setSrc] = useState(
    () => readCachedThumbnail(scope, mapId, fingerprint) ?? "",
  );

  useEffect(() => {
    const cached = readCachedThumbnail(scope, mapId, fingerprint);
    if (cached) {
      setSrc(cached);
      return;
    }
    let cancelled = false;
    const draw = () => {
      if (cancelled) return;
      const drawn = galaxyThumbnailDataUrl(scope, mapId, campaign);
      if (!cancelled) setSrc(drawn);
    };
    const idle = window.requestIdleCallback?.(draw, { timeout: 400 });
    const timer = idle == null ? window.setTimeout(draw, 0) : null;
    return () => {
      cancelled = true;
      if (idle != null) window.cancelIdleCallback?.(idle);
      if (timer != null) window.clearTimeout(timer);
    };
  }, [scope, mapId, campaign, fingerprint]);

  return <img className="library-thumb" src={src || undefined} alt="" />;
}
