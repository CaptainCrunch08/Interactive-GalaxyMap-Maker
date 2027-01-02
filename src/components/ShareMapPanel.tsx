import { useCallback, useEffect, useMemo, useState } from "react";
import { FactionSwatch } from "./FactionSwatch";
import {
  CloudApiError,
  INVITE_EXPIRY_DAYS,
  ROLE_LABELS,
  canRunCampaign,
  createShareLink,
  getShareLink,
  listMapMembers,
  removeMapMember,
  revokeShareLink,
  setMapMemberRole,
  transferMapOwnership,
  unblockMapMember,
  updateMyDisplayName,
  type CloudMapBlock,
  type CloudMapMembersResponse,
  type CloudShareLink,
  type InviteExpiryDays,
  type InviteRole,
  type MapRole,
  type MemberRole,
} from "../lib/cloudMapsApi";
import {
  formatPlayerLabel,
  getGuestDisplayName,
  setGuestDisplayName,
} from "../lib/guestIdentity";
import { useCampaignStore } from "../store/useCampaignStore";
import { useConfirm } from "../lib/useConfirm";
import { normalizeCampaignPlay } from "../types/campaign";
import { moduleEnabled } from "../lib/projectConfig";
import {
  interleavedPlayerTurnOrder,
  playerDisplayName,
} from "../lib/play";
import { rootFactions } from "../lib/federation";
import {
  ensureMapOnCloud,
  flushCloudSavesNow,
  focusCloudMap,
  forgetLeftMap,
  subscribeMapLive,
} from "../lib/cloudSync";

/** Membership lives in D1, not the campaign revision; refresh while the panel is open. */
const ROSTER_REFRESH_MS = 15_000;

function inviteUrl(token: string, mapId: string): string {
  const url = new URL(window.location.origin);
  url.searchParams.set("join", token);
  url.searchParams.set("map", mapId);
  return url.toString();
}

type RosterPlayer = {
  id: string;
  label: string;
  role: MapRole;
};

export function ShareMapPanel({ mapId }: { mapId: string }) {
  const { ask, dialog } = useConfirm();
  const campaign = useCampaignStore((s) => s.campaign);
  const mapRoles = useCampaignStore((s) => s.mapRoles);
  const setPlayerEmailForFaction = useCampaignStore(
    (s) => s.setPlayerEmailForFaction,
  );
  const setFactionCoPlayers = useCampaignStore((s) => s.setFactionCoPlayers);
  const setUnassignedFactionControl = useCampaignStore((s) => s.setUnassignedFactionControl);
  const syncPlayerRoster = useCampaignStore((s) => s.syncPlayerRoster);
  const localRole: MapRole = mapRoles[mapId] ?? "owner";
  const play = normalizeCampaignPlay(campaign.play);

  const [data, setData] = useState<CloudMapMembersResponse | null>(null);
  const [shareLink, setShareLink] = useState<CloudShareLink | null>(null);
  const [linkRole, setLinkRole] = useState<InviteRole>("player");
  const [linkDays, setLinkDays] = useState<InviteExpiryDays>(7);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [myName, setMyName] = useState(getGuestDisplayName() ?? "");

  const role: MapRole = data?.role ?? localRole;
  const isOwner = role === "owner";
  const runsCampaign = canRunCampaign(role);
  const you = data?.you ?? "";
  const blocked: CloudMapBlock[] = data?.blocked ?? [];

  const labelFor = useCallback(
    (identity: string, displayName?: string | null) =>
      formatPlayerLabel(identity, displayName ?? playerDisplayName(play, identity)),
    [play],
  );

  const refresh = useCallback(async () => {
    try {
      const next = await listMapMembers(mapId);
      setData(next);
      if (next.role === "owner") {
        try {
          const linkData = await getShareLink(mapId);
          setShareLink(linkData.link ?? null);
          if (linkData.link) setLinkRole(linkData.link.role);
        } catch {
          // Share-link API may be unavailable; roster still useful.
        }
      }
      // Hosts keep the campaign's roster (turn order hint, names) in step with membership.
      if (canRunCampaign(next.role)) {
        const order = [next.owner.playerId, ...next.members.map((m) => m.playerId)].filter(Boolean);
        const names: Record<string, string> = {};
        if (next.owner.displayName?.trim()) names[next.owner.playerId] = next.owner.displayName.trim();
        for (const m of next.members) {
          if (m.displayName?.trim()) names[m.playerId] = m.displayName.trim();
        }
        syncPlayerRoster({ playerOrder: order, displayNames: names });
      }
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load players");
    }
  }, [mapId, syncPlayerRoster]);

  useEffect(() => {
    setData(null);
    setShareLink(null);
    setCopied(false);
    setError(null);
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const id = window.setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, ROSTER_REFRESH_MS);
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    const stopLive = subscribeMapLive((liveMapId, live) => {
      if (liveMapId !== mapId) return;
      setData(live);
      if (canRunCampaign(live.role)) {
        const order = [live.owner.playerId, ...live.members.map((m) => m.playerId)].filter(Boolean);
        const names: Record<string, string> = {};
        if (live.owner.displayName?.trim()) names[live.owner.playerId] = live.owner.displayName.trim();
        for (const m of live.members) {
          if (m.displayName?.trim()) names[m.playerId] = m.displayName.trim();
        }
        syncPlayerRoster({ playerOrder: order, displayNames: names });
      }
    });
    return () => {
      window.clearInterval(id);
      window.removeEventListener("focus", onFocus);
      stopLive();
    };
  }, [refresh, mapId, syncPlayerRoster]);

  const roster: RosterPlayer[] = useMemo(() => {
    if (!data) return [];
    const list: RosterPlayer[] = [];
    if (data.owner.playerId) {
      list.push({
        id: data.owner.playerId,
        label: labelFor(data.owner.playerId, data.owner.displayName),
        role: "owner",
      });
    }
    for (const m of data.members) {
      list.push({ id: m.playerId, label: labelFor(m.playerId, m.displayName), role: m.role });
    }
    return list;
  }, [data, labelFor]);

  const seatable = roster.filter((p) => p.role !== "viewer");
  const heads = rootFactions(campaign.factions ?? []);
  const canSeat = runsCampaign;

  const factionsByPlayer = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const f of heads) {
      const holders = [
        play.playerEmailsByFactionId?.[f.id],
        ...(play.coPlayersByFactionId?.[f.id] ?? []),
      ].filter((p): p is string => Boolean(p));
      for (const pid of holders) {
        const list = map.get(pid) ?? [];
        list.push(f.id);
        map.set(pid, list);
      }
    }
    return map;
  }, [heads, play.playerEmailsByFactionId, play.coPlayersByFactionId]);

  const factionNames = (ids: string[]) =>
    ids.map((id) => heads.find((f) => f.id === id)?.name ?? id).join(", ");
  const myFactions = factionsByPlayer.get(you) ?? [];

  const previewOrder = useMemo(
    () =>
      play.active
        ? play.turnOrder
        : interleavedPlayerTurnOrder(
            campaign.factions,
            play.playerEmailsByFactionId,
            (play.playerOrder?.length ?? 0) > 0
              ? (play.playerOrder ?? [])
              : roster.map((p) => p.id),
          ),
    [campaign.factions, play.active, play.turnOrder, play.playerEmailsByFactionId, play.playerOrder, roster],
  );

  const run = async (action: () => Promise<void>, fallback: string) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : fallback);
    } finally {
      setBusy(false);
    }
  };

  const onCopyLink = () =>
    run(async () => {
      // Local-only galaxies 404 on share-link until uploaded under this identity.
      const cloudMapId = await ensureMapOnCloud(mapId);
      await flushCloudSavesNow();
      let link: CloudShareLink | null = null;
      try {
        link = (await getShareLink(cloudMapId)).link;
      } catch (err) {
        if (!(err instanceof CloudApiError) || err.status !== 404) throw err;
      }
      if (!link || link.role !== linkRole) {
        link = (await createShareLink(cloudMapId, linkRole, linkDays)).link;
      }
      if (!link?.token) throw new Error("Server did not return an invite token");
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
    }, "Could not copy invite link");

  const onNewLink = () =>
    run(async () => {
      const cloudMapId = await ensureMapOnCloud(mapId);
      setShareLink((await createShareLink(cloudMapId, linkRole, linkDays)).link);
    }, "Could not create invite link");

  const onRevokeLink = () =>
    run(async () => {
      await revokeShareLink(mapId);
      setShareLink(null);
    }, "Could not revoke invite link");

  const onRemove = (p: RosterPlayer) => {
    const leaving = p.id === you;
    void ask(
      leaving
        ? "Leave this galaxy? It will be removed from this browser. You can rejoin with an invite link."
        : `Remove ${p.label}? They won't be able to rejoin with an invite link until you allow them back.`,
      {
        title: leaving ? "Leave galaxy" : "Remove player",
        confirmLabel: leaving ? "Leave" : "Remove",
      },
    ).then((confirmed) => {
    if (!confirmed) return;
    void run(async () => {
      await removeMapMember(mapId, p.id);
      if (leaving) {
        forgetLeftMap(mapId);
        return;
      }
      for (const [fid, assigned] of Object.entries(play.playerEmailsByFactionId ?? {})) {
        if (assigned === p.id) setPlayerEmailForFaction(fid, null);
      }
      for (const [fid, list] of Object.entries(play.coPlayersByFactionId ?? {})) {
        if (list.includes(p.id)) setFactionCoPlayers(fid, list.filter((x) => x !== p.id));
      }
      await refresh();
    }, leaving ? "Could not leave" : "Remove failed");
    });
  };

  const onRoleChange = (p: RosterPlayer, next: MemberRole) =>
    run(async () => {
      setData(await setMapMemberRole(mapId, p.id, next));
    }, "Could not change role");

  const onTransfer = (p: RosterPlayer) => {
    void ask(
      `Make ${p.label} the owner of this galaxy? You will stay on as a game master, ` +
        "but only the new owner can manage players, invites, or delete it.",
      { title: "Transfer ownership", confirmLabel: "Transfer" },
    ).then((confirmed) => {
      if (!confirmed) return;
      void run(async () => {
        await flushCloudSavesNow();
        await transferMapOwnership(mapId, p.id);
        await focusCloudMap(mapId);
        await refresh();
      }, "Could not transfer ownership");
    });
  };

  const onUnblock = (playerId: string) =>
    run(async () => {
      await unblockMapMember(mapId, playerId);
      await refresh();
    }, "Could not allow player back");

  const onSaveName = () =>
    run(async () => {
      const trimmed = myName.trim().slice(0, 48);
      setGuestDisplayName(trimmed);
      setData(await updateMyDisplayName(mapId, trimmed));
      if (runsCampaign && you) {
        syncPlayerRoster({ playerOrder: [], displayNames: { [you]: trimmed } });
      }
    }, "Could not save display name");

  return (
    <div className="space-y-3">
      <div>
        <p className="text-[10px] font-display uppercase tracking-[0.16em] text-cyan">
          Multiplayer
        </p>
        <p className="text-[10px] text-muted mt-1 leading-relaxed">
          You are {role === "owner" || role === "gm" ? "the " : "a "}
          <span className="text-star">{ROLE_LABELS[role].toLowerCase()}</span>
          {myFactions.length > 0 ? ` · your factions: ${factionNames(myFactions)}` : ""}.{" "}
          {role === "player"
            ? moduleEnabled(campaign, "campaign")
              ? "You play your factions on their turns."
              : "You can view this shared project. Editing stays with the Owner and Game Masters."
            : role === "viewer"
              ? "You can watch but not change this galaxy."
              : moduleEnabled(campaign, "campaign")
                ? "Turns rotate one faction per player until everyone is out."
                : "Invite others to view or collaborate. Structured turns are off for this project."}
        </p>
      </div>

      {data && (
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
              disabled={!myName.trim() || busy}
              onClick={() => void onSaveName()}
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
        <ul className="space-y-1.5 text-[11px]">
          {roster.map((p) => {
            const factionIds = factionsByPlayer.get(p.id) ?? [];
            const names = factionNames(factionIds);
            return (
              <li key={p.id} className="text-fog space-y-0.5">
                <div className="flex items-start justify-between gap-2">
                  <span className="min-w-0">
                    <span className="text-star truncate block">
                      {p.label}
                      {p.id === you ? " (you)" : ""}
                    </span>
                    <span className="text-[9px] text-muted block">
                      {factionIds.length} faction
                      {factionIds.length === 1 ? "" : "s"}
                      {names ? ` · ${names}` : ""}
                    </span>
                  </span>
                  <span className="flex items-center gap-1 shrink-0 pt-0.5">
                    {isOwner && p.role !== "owner" ? (
                      <select
                        className="hud-input text-[10px] py-0"
                        value={p.role}
                        disabled={busy}
                        aria-label={`Role for ${p.label}`}
                        onChange={(e) => void onRoleChange(p, e.target.value as MemberRole)}
                      >
                        <option value="gm">{ROLE_LABELS.gm}</option>
                        <option value="player">{ROLE_LABELS.player}</option>
                        <option value="viewer">{ROLE_LABELS.viewer}</option>
                      </select>
                    ) : (
                      <span className="text-[9px] uppercase tracking-wider text-muted">
                        {ROLE_LABELS[p.role]}
                      </span>
                    )}
                    {((isOwner && p.role !== "owner") || (p.id === you && p.role !== "owner")) && (
                      <button
                        type="button"
                        className="text-danger text-[10px] px-1"
                        disabled={busy}
                        onClick={() => onRemove(p)}
                        title={p.id === you ? "Leave galaxy" : "Remove and ban player"}
                        aria-label={p.id === you ? "Leave galaxy" : `Remove ${p.label}`}
                      >
                        ×
                      </button>
                    )}
                  </span>
                </div>
                {isOwner && p.role !== "owner" && (
                  <button
                    type="button"
                    className="text-[9px] text-muted hover:text-star underline"
                    disabled={busy}
                    onClick={() => onTransfer(p)}
                  >
                    Make owner
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      </div>

      {isOwner && blocked.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-[9px] font-display uppercase tracking-wider text-muted">
            Removed players ({blocked.length})
          </p>
          <ul className="space-y-1 text-[11px]">
            {blocked.map((b) => (
              <li key={b.playerId} className="flex items-center justify-between gap-2 text-fog">
                <span className="truncate">{labelFor(b.playerId, b.displayName)}</span>
                <button
                  type="button"
                  className="hud-btn shrink-0 text-[10px]"
                  disabled={busy}
                  title="Let this player join again with an invite link"
                  onClick={() => void onUnblock(b.playerId)}
                >
                  Allow back
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {isOwner && (
        <div className="space-y-1.5">
          <p className="text-[9px] font-display uppercase tracking-wider text-muted">
            Invite link
          </p>
          <div className="settings-invite-row">
            <label className="settings-field">
              Invite as
              <select
                className="hud-input"
                value={linkRole}
                disabled={busy}
                aria-label="Invite role"
                onChange={(e) => setLinkRole(e.target.value === "viewer" ? "viewer" : "player")}
              >
                <option value="player">
                  {moduleEnabled(campaign, "campaign")
                    ? "Player (plays turns)"
                    : "Player (shared access)"}
                </option>
                <option value="viewer">Spectator (read-only)</option>
              </select>
            </label>
            <label className="settings-field">
              Link expires
              <select
                className="hud-input"
                value={linkDays}
                disabled={busy}
                aria-label="Invite expires after"
                onChange={(e) => setLinkDays(Number(e.target.value) as InviteExpiryDays)}
              >
                {INVITE_EXPIRY_DAYS.map((d) => (
                  <option key={d} value={d}>
                    {d === 1 ? "1 day" : `${d} days`}
                  </option>
                ))}
              </select>
            </label>
          </div>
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
              onClick={() => void onNewLink()}
            >
              New
            </button>
            {shareLink && (
              <button
                type="button"
                className="hud-btn text-[11px] text-danger"
                disabled={busy}
                title="Stop the current link from working"
                onClick={() => void onRevokeLink()}
              >
                Revoke
              </button>
            )}
          </div>
          {shareLink && (
            <p className="text-[9px] text-muted break-all leading-relaxed">
              {inviteUrl(shareLink.token, mapId)}
              <span className="block">
                {ROLE_LABELS[shareLink.role]} link · expires{" "}
                {new Date(shareLink.expiresAt).toLocaleDateString()}
              </span>
            </p>
          )}
        </div>
      )}

      {heads.length > 0 && moduleEnabled(campaign, "campaign") && (
        <div className="space-y-1.5">
          <p className="text-[9px] font-display uppercase tracking-wider text-muted">
            Faction seats
          </p>
          {heads.map((f) => {
            const primary = play.playerEmailsByFactionId?.[f.id] ?? "";
            const co = play.coPlayersByFactionId?.[f.id] ?? [];
            const addable = seatable.filter((p) => p.id !== primary && !co.includes(p.id));
            return (
              <div key={f.id} className="space-y-0.5">
                <label className="block space-y-0.5">
                  <span className="text-[10px] text-star flex items-center gap-1.5">
                    <FactionSwatch color={f.color} />
                    {f.name}
                  </span>
                  <select
                    className="hud-input w-full text-[11px]"
                    value={primary}
                    disabled={!canSeat}
                    onChange={(e) => {
                      setPlayerEmailForFaction(f.id, e.target.value || null);
                      void flushCloudSavesNow();
                    }}
                  >
                    <option value="">Unassigned</option>
                    {seatable.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </label>
                {primary && (co.length > 0 || (canSeat && addable.length > 0)) && (
                  <div className="flex flex-wrap items-center gap-1 text-[10px] text-muted">
                    <span>Shared with</span>
                    {co.map((pid) => (
                      <span
                        key={pid}
                        className="inline-flex items-center rounded border border-panel-border px-1 text-fog"
                      >
                        {labelFor(pid)}
                        {canSeat && (
                          <button
                            type="button"
                            className="ml-1 text-danger"
                            aria-label={`Remove ${labelFor(pid)} from ${f.name}`}
                            onClick={() => {
                              setFactionCoPlayers(f.id, co.filter((x) => x !== pid));
                              void flushCloudSavesNow();
                            }}
                          >
                            ×
                          </button>
                        )}
                      </span>
                    ))}
                    {canSeat && addable.length > 0 && (
                      <select
                        className="hud-input text-[10px] py-0"
                        value=""
                        aria-label={`Share ${f.name} with another player`}
                        onChange={(e) => {
                          if (e.target.value) {
                            setFactionCoPlayers(f.id, [...co, e.target.value]);
                            void flushCloudSavesNow();
                          }
                        }}
                      >
                        <option value="">+ add</option>
                        {addable.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.label}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                )}
              </div>
            );
          })}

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

          {runsCampaign && (
            <label className="flex items-start gap-2 text-[10px] text-muted">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={play.unassignedFactionControl === "anyPlayer"}
                onChange={(e) =>
                  setUnassignedFactionControl(e.target.checked ? "anyPlayer" : "runners")
                }
              />
              <span>
                Any player may play unassigned factions. When this is off, only the
                Owner and Game Masters can.
              </span>
            </label>
          )}

          {play.roundBreak ? (
            <p className="text-[10px] text-muted">
              Round {play.round - 1} is over. The owner or a game master can reassign
              factions, then start round {play.round}.
            </p>
          ) : play.active ? (
            <p className="text-[10px] text-muted">
              Seat changes apply now. This round keeps the current turn order;
              the next round uses the new seats. Active:{" "}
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
              {runsCampaign
                ? "Assign factions, then Start campaign. Turns go around the circle one faction at a time, starting with the owner."
                : "The owner or a game master assigns factions and starts the campaign."}
            </p>
          )}
        </div>
      )}

      {error && (
        <p className="text-[10px] text-danger whitespace-pre-wrap" role="alert">
          {error}
        </p>
      )}
      {dialog}
    </div>
  );
}
