import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CloudApiError,
  createShareLink,
  getShareLink,
  inviteMapMember,
  listMapMembers,
  removeMapMember,
  updateMyDisplayName,
  type CloudMapMember,
  type CloudShareLink,
  type MapRole,
} from "../lib/cloudMapsApi";
import {
  formatPlayerLabel,
  getGuestDisplayName,
  setGuestDisplayName,
} from "../lib/guestIdentity";
import { useCampaignStore } from "../store/useCampaignStore";
import { normalizeCampaignPlay } from "../types/campaign";
import {
  interleavedPlayerTurnOrder,
  playerDisplayName,
} from "../lib/play";
import { rootFactions } from "../lib/federation";
import { ensureMapOnCloud, flushCloudSavesNow } from "../lib/cloudSync";

function inviteUrl(token: string, mapId: string): string {
  const url = new URL(window.location.origin);
  url.searchParams.set("join", token);
  url.searchParams.set("map", mapId);
  return url.toString();
}

type RosterPlayer = {
  id: string;
  label: string;
  role: "owner" | "editor" | "viewer";
};

export function ShareMapPanel({ mapId }: { mapId: string }) {
  const campaign = useCampaignStore((s) => s.campaign);
  const cloudUserEmail = useCampaignStore((s) => s.cloudUserEmail);
  const mapRoles = useCampaignStore((s) => s.mapRoles);
  const setPlayerEmailForFaction = useCampaignStore(
    (s) => s.setPlayerEmailForFaction,
  );
  const syncPlayerRoster = useCampaignStore((s) => s.syncPlayerRoster);
  const role: MapRole = mapRoles[mapId] ?? "owner";
  const play = normalizeCampaignPlay(campaign.play);

  const [ownerEmail, setOwnerEmail] = useState("");
  const [members, setMembers] = useState<CloudMapMember[]>([]);
  const [shareLink, setShareLink] = useState<CloudShareLink | null>(null);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<"editor" | "viewer">("editor");
  const [linkRole, setLinkRole] = useState<"editor" | "viewer">("editor");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showEmailInvite, setShowEmailInvite] = useState(false);
  const [myName, setMyName] = useState(getGuestDisplayName() ?? "");

  const labelFor = useCallback(
    (identity: string, displayName?: string | null) => {
      const fromCampaign = playerDisplayName(play, identity);
      if (identity === cloudUserEmail) {
        return formatPlayerLabel(
          identity,
          displayName ?? fromCampaign ?? getGuestDisplayName() ?? "You",
        );
      }
      return formatPlayerLabel(identity, displayName ?? fromCampaign);
    },
    [cloudUserEmail, play],
  );

  const refresh = useCallback(async () => {
    try {
      const data = await listMapMembers(mapId);
      const nextMembers = Array.isArray(data.members) ? data.members : [];
      setOwnerEmail(
        typeof data.ownerEmail === "string" ? data.ownerEmail : "",
      );
      setMembers(nextMembers);
      if (role === "owner") {
        try {
          const linkData = await getShareLink(mapId);
          setShareLink(linkData.link ?? null);
          if (linkData.link) setLinkRole(linkData.link.role);
        } catch {
          // Share-link API may be unavailable; roster still useful.
        }
      }

      const order = [
        typeof data.ownerEmail === "string" ? data.ownerEmail : "",
        ...nextMembers.map((m) => m.email),
      ].filter(Boolean);
      const names: Record<string, string> = {};
      if (data.ownerEmail === cloudUserEmail) {
        const self = getGuestDisplayName();
        if (self) names[data.ownerEmail] = self;
      }
      for (const m of nextMembers) {
        if (m.displayName?.trim()) names[m.email] = m.displayName.trim();
        if (m.email === cloudUserEmail) {
          const self = getGuestDisplayName();
          if (self) names[m.email] = self;
        }
      }
      // Keep existing campaign names when API has none.
      const existing =
        useCampaignStore.getState().campaign.play?.playerDisplayNamesById ?? {};
      for (const [id, name] of Object.entries(existing)) {
        if (!names[id] && name) names[id] = name;
      }
      syncPlayerRoster({ playerOrder: order, displayNames: names });
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load players");
    }
  }, [mapId, role, cloudUserEmail, syncPlayerRoster]);

  useEffect(() => {
    setShareLink(null);
    setCopied(false);
    setError(null);
    void refresh();
  }, [refresh]);

  // Membership lives in D1 (not campaign revision) — poll so the host sees
  // joiners without refreshing the page.
  useEffect(() => {
    const id = window.setInterval(() => {
      void refresh();
    }, 4000);
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => {
      window.clearInterval(id);
      window.removeEventListener("focus", onFocus);
    };
  }, [refresh]);

  const roster: RosterPlayer[] = useMemo(() => {
    const list: RosterPlayer[] = [];
    const ownerId = ownerEmail || (role === "owner" ? cloudUserEmail : null);
    if (ownerId) {
      list.push({
        id: ownerId,
        label: labelFor(ownerId),
        role: "owner",
      });
    }
    for (const m of members) {
      if (ownerId && m.email === ownerId) continue;
      list.push({
        id: m.email,
        label: labelFor(m.email, m.displayName),
        role: m.role,
      });
    }
    // Campaign roster fallback when the members API is down / empty.
    for (const id of play.playerOrder ?? []) {
      if (list.some((p) => p.id === id)) continue;
      list.push({
        id,
        label: labelFor(id),
        role: "editor",
      });
    }
    return list;
  }, [ownerEmail, members, labelFor, role, cloudUserEmail, play.playerOrder]);

  const editors = roster.filter((p) => p.role !== "viewer");
  const heads = rootFactions(campaign.factions ?? []);

  const factionsByPlayer = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const f of heads) {
      const pid = play.playerEmailsByFactionId?.[f.id];
      if (!pid) continue;
      const list = map.get(pid) ?? [];
      list.push(f.id);
      map.set(pid, list);
    }
    return map;
  }, [heads, play.playerEmailsByFactionId]);

  const previewOrder = useMemo(
    () =>
      interleavedPlayerTurnOrder(
        campaign.factions,
        play.playerEmailsByFactionId,
        (play.playerOrder?.length ?? 0) > 0
          ? (play.playerOrder ?? [])
          : roster.map((p) => p.id),
      ),
    [campaign.factions, play.playerEmailsByFactionId, play.playerOrder, roster],
  );

  const onCopyLink = async () => {
    setBusy(true);
    setError(null);
    try {
      // Local-only galaxies 404 on share-link until uploaded under this identity.
      const cloudMapId = await ensureMapOnCloud(mapId);
      await flushCloudSavesNow();
      // Always resolve against the cloud map id — never reuse a token from
      // another galaxy the GM had open earlier.
      let link: CloudShareLink | null = null;
      try {
        link = (await getShareLink(cloudMapId)).link;
      } catch (err) {
        if (!(err instanceof CloudApiError) || err.status !== 404) throw err;
      }
      if (!link || link.role !== linkRole) {
        const data = await createShareLink(cloudMapId, linkRole);
        link = data.link;
      }
      if (!link?.token) {
        throw new Error("Server did not return an invite token");
      }
      setShareLink(link);
      const url = inviteUrl(link.token, cloudMapId);
      try {
        await navigator.clipboard.writeText(url);
      } catch {
        // Clipboard may be blocked; still show the URL for manual copy.
        setError(`Copy blocked by the browser — select and copy:\n${url}`);
        return;
      }
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not copy invite link",
      );
    } finally {
      setBusy(false);
    }
  };

  const onRegenLink = async () => {
    setBusy(true);
    setError(null);
    try {
      const cloudMapId = await ensureMapOnCloud(mapId);
      const data = await createShareLink(cloudMapId, linkRole);
      setShareLink(data.link);
    } catch (err) {
      setError(
        err instanceof CloudApiError
          ? err.message
          : err instanceof Error
            ? err.message
            : "Could not create invite link",
      );
    } finally {
      setBusy(false);
    }
  };

  const onInvite = async () => {
    setBusy(true);
    setError(null);
    try {
      const data = await inviteMapMember(mapId, inviteEmail, inviteRole);
      setOwnerEmail(data.ownerEmail);
      setMembers(data.members);
      setInviteEmail("");
      await refresh();
    } catch (err) {
      setError(
        err instanceof CloudApiError
          ? err.message
          : err instanceof Error
            ? err.message
            : "Invite failed",
      );
    } finally {
      setBusy(false);
    }
  };

  const onRemove = async (email: string) => {
    setBusy(true);
    setError(null);
    try {
      await removeMapMember(mapId, email);
      for (const [fid, assigned] of Object.entries(
        play.playerEmailsByFactionId ?? {},
      )) {
        if (assigned === email) setPlayerEmailForFaction(fid, null);
      }
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Remove failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3 border-t border-panel-border/60 pt-3 mt-3">
      <div>
        <p className="text-[10px] font-display uppercase tracking-[0.16em] text-cyan">
          Multiplayer
        </p>
        <p className="text-[10px] text-muted mt-1 leading-relaxed">
          {roster.length} player{roster.length === 1 ? "" : "s"} in this game
          (updates every few seconds while this panel is open). Owner assigns
          factions; turns rotate one faction per player until everyone is out.
        </p>
      </div>

      {cloudUserEmail && (
        <label className="block space-y-0.5">
          <span className="text-[9px] font-display uppercase tracking-wider text-muted">
            Your display name
          </span>
          <div className="flex gap-1.5">
            <input
              className="hud-input flex-1 text-[11px]"
              value={myName}
              maxLength={48}
              placeholder="e.g. Alex"
              onChange={(e) => setMyName(e.target.value)}
            />
            <button
              type="button"
              className="hud-btn text-[11px]"
              disabled={!myName.trim() || !cloudUserEmail || busy}
              onClick={() => {
                const trimmed = myName.trim().slice(0, 48);
                const self = cloudUserEmail;
                if (!self) return;
                setBusy(true);
                setError(null);
                setGuestDisplayName(trimmed);
                const order =
                  (play.playerOrder?.length ?? 0) > 0
                    ? (play.playerOrder ?? [])
                    : [self, ...members.map((m) => m.email)].filter(Boolean);
                syncPlayerRoster({
                  playerOrder: order,
                  displayNames: { [self]: trimmed },
                });
                void (async () => {
                  try {
                    await updateMyDisplayName(mapId, trimmed);
                    await flushCloudSavesNow();
                    await refresh();
                  } catch (err) {
                    setError(
                      err instanceof Error
                        ? err.message
                        : "Could not save display name",
                    );
                  } finally {
                    setBusy(false);
                  }
                })();
              }}
            >
              Save
            </button>
          </div>
        </label>
      )}

      <div className="space-y-1.5">
        <p className="text-[9px] font-display uppercase tracking-wider text-muted">
          Players ({roster.length})
        </p>
        <ul className="space-y-1 text-[11px]">
          {roster.map((p) => {
            const factionIds = factionsByPlayer.get(p.id) ?? [];
            const factionNames = factionIds
              .map((id) => heads.find((f) => f.id === id)?.name ?? id)
              .join(", ");
            return (
              <li
                key={p.id}
                className="flex items-start justify-between gap-2 text-fog"
              >
                <span className="min-w-0">
                  <span className="text-star truncate block">{p.label}</span>
                  <span className="text-[9px] text-muted block">
                    {factionIds.length} faction
                    {factionIds.length === 1 ? "" : "s"}
                    {factionNames ? ` · ${factionNames}` : ""}
                  </span>
                </span>
                <span className="flex items-center gap-1 shrink-0 pt-0.5">
                  <span className="text-[9px] uppercase tracking-wider text-muted">
                    {p.role}
                  </span>
                  {(role === "owner" || cloudUserEmail === p.id) &&
                    p.role !== "owner" && (
                      <button
                        type="button"
                        className="text-crimson text-[10px] px-1"
                        disabled={busy}
                        onClick={() => void onRemove(p.id)}
                        title={
                          cloudUserEmail === p.id ? "Leave map" : "Remove player"
                        }
                      >
                        ×
                      </button>
                    )}
                </span>
              </li>
            );
          })}
        </ul>
      </div>

      {role === "owner" && (
        <div className="space-y-1.5">
          <p className="text-[9px] font-display uppercase tracking-wider text-muted">
            Invite link
          </p>
          <select
            className="hud-input w-full text-[11px]"
            value={linkRole}
            disabled={busy}
            onChange={(e) => {
              const next = e.target.value === "viewer" ? "viewer" : "editor";
              setLinkRole(next);
            }}
          >
            <option value="editor">Editor (plays turns)</option>
            <option value="viewer">Viewer (read-only)</option>
          </select>
          <div className="flex gap-1.5">
            <button
              type="button"
              className="hud-btn hud-btn-active flex-1 text-[11px]"
              disabled={busy}
              onClick={() => void onCopyLink()}
            >
              {copied ? "Copied!" : "Copy invite link"}
            </button>
            <button
              type="button"
              className="hud-btn text-[11px]"
              disabled={busy}
              title="Invalidate the old link and create a new one"
              onClick={() => void onRegenLink()}
            >
              Regen
            </button>
          </div>
          {shareLink && (
            <p className="text-[9px] text-muted break-all leading-relaxed">
              {inviteUrl(shareLink.token, mapId)}
            </p>
          )}

          <button
            type="button"
            className="text-[10px] text-muted hover:text-cyan underline-offset-2 hover:underline"
            onClick={() => setShowEmailInvite((v) => !v)}
          >
            {showEmailInvite ? "Hide email invite" : "Invite by Access email…"}
          </button>

          {showEmailInvite && (
            <div className="space-y-1.5 pt-1">
              <input
                type="email"
                className="hud-input w-full text-[11px]"
                placeholder="player@email.com"
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                disabled={busy}
              />
              <div className="flex gap-1.5">
                <select
                  className="hud-input flex-1 text-[11px]"
                  value={inviteRole}
                  onChange={(e) =>
                    setInviteRole(
                      e.target.value === "viewer" ? "viewer" : "editor",
                    )
                  }
                  disabled={busy}
                >
                  <option value="editor">Editor</option>
                  <option value="viewer">Viewer</option>
                </select>
                <button
                  type="button"
                  className="hud-btn text-[11px]"
                  disabled={busy || !inviteEmail.includes("@")}
                  onClick={() => void onInvite()}
                >
                  Invite
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {heads.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-[9px] font-display uppercase tracking-wider text-muted">
            Assign factions (GM)
          </p>
          {heads.map((f) => (
            <label key={f.id} className="block space-y-0.5">
              <span className="text-[10px] text-star flex items-center gap-1.5">
                <span
                  className="inline-block w-2 h-2 rounded-full border border-white/20"
                  style={{ background: f.color }}
                />
                {f.name}
              </span>
              <select
                className="hud-input w-full text-[11px]"
                value={play.playerEmailsByFactionId?.[f.id] ?? ""}
                disabled={role !== "owner"}
                onChange={(e) =>
                  setPlayerEmailForFaction(f.id, e.target.value || null)
                }
              >
                <option value="">Unassigned</option>
                {editors.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
            </label>
          ))}

          {previewOrder.length > 0 && (
            <div className="pt-1 space-y-0.5">
              <p className="text-[9px] font-display uppercase tracking-wider text-muted">
                Turn order preview
              </p>
              <p className="text-[10px] text-fog leading-relaxed">
                {previewOrder
                  .map((fid) => {
                    const f = heads.find((x) => x.id === fid);
                    const pid = play.playerEmailsByFactionId?.[fid];
                    const who = pid ? labelFor(pid) : "open";
                    return `${f?.name ?? fid} (${who})`;
                  })
                  .join(" → ")}
              </p>
            </div>
          )}

          {play.active ? (
            <p className="text-[10px] text-muted">
              Active:{" "}
              {play.activeFactionId
                ? (() => {
                    const fid = play.activeFactionId;
                    const f = heads.find((x) => x.id === fid);
                    const pid = play.playerEmailsByFactionId?.[fid ?? ""];
                    return `${f?.name ?? fid}${pid ? ` · ${labelFor(pid)}` : ""}`;
                  })()
                : "—"}
            </p>
          ) : (
            <p className="text-[10px] text-muted">
              Assign factions, then Start campaign. Order rotates across
              players one faction at a time.
            </p>
          )}
        </div>
      )}

      {error && <p className="text-[10px] text-crimson">{error}</p>}
    </div>
  );
}
