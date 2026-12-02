import React, { useEffect, useState } from "react";
import type { apiClient, Session } from "./api";

export function ApprovedPhotoPicker({ api, session, destination, excluded = [], onChoose, action, disabled }: {
  api: ReturnType<typeof apiClient>;
  session: Session;
  destination: "private-album" | "chat-photo" | "chat-video" | "chat-audio";
  excluded?: readonly string[];
  onChoose(id: string): Promise<void>;
  action: string;
  disabled?: boolean;
}) {
  const [rows, setRows] = useState<{ id: string; submittedAt: number; mimeType: string }[]>([]);
  const [selected, setSelected] = useState("");
  const [preview, setPreview] = useState<{ id: string; url: string }>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const token = session.sessionToken;

  useEffect(() => {
    let active = true;
    void api.memberRequest<{ submissions?: unknown }>(token, "/media-review")
      .then(({ submissions }) => {
        if (!Array.isArray(submissions)) throw new Error("Approved photos are temporarily unavailable.");
        if (active) setRows(submissions.filter((row): row is { id: string; status: string; destination: string; submittedAt: number; mimeType: string } =>
          typeof row === "object" && row !== null && typeof (row as any).id === "string" &&
          typeof (row as any).status === "string" && typeof (row as any).destination === "string" &&
          typeof (row as any).submittedAt === "number" && typeof (row as any).mimeType === "string" &&
          (row as any).status === "approved" && (row as any).destination === destination));
      })
      .catch(error => { if (active) setError(error instanceof Error ? error.message : "Approved photos are temporarily unavailable."); });
    return () => { active = false; };
  }, [api, token, destination]);

  useEffect(() => {
    if (!selected) return;
    let active = true;
    let url: string | undefined;
    const previewPurpose = destination === "chat-photo" || destination === "private-album" ? "approved-photo-preview" : "approved-chat-media-preview";
    void api.memberPhoto(token, selected, previewPurpose).then(blob => {
      if (active) {
        url = URL.createObjectURL(blob);
        setPreview({ id: selected, url });
      }
    }).catch(error => { if (active) setError(error.message); });
    return () => { active = false; if (url) URL.revokeObjectURL(url); };
  }, [api, token, selected]);

  return <div className="rd-settings-body">
    <label className="rd-field"><span>Approved photo</span><select className="rd-input" value={selected} onChange={event => {
      setSelected(event.target.value);
      setError("");
    }}>
      <option value="">Choose a photo</option>
      {rows.filter(row => !excluded.includes(row.id)).map(row =>
        <option key={row.id} value={row.id}>{new Date(row.submittedAt).toLocaleString()}</option>)}
    </select></label>
    {selected && preview?.id === selected && (() => {
      const mimeType = rows.find(row => row.id === selected)?.mimeType ?? "";
      if (mimeType.startsWith("video/")) return <video src={preview.url} controls style={{ maxWidth: 240, width: "100%" }} />;
      if (mimeType.startsWith("audio/")) return <audio src={preview.url} controls />;
      return <img src={preview.url} alt="Selected approved photo" style={{ maxWidth: 240, width: "100%" }} />;
    })()}
    <p className="rd-caption">Submit photos for review in Settings → Profile.</p>
    <button type="button" className="rd-btn" disabled={!selected || excluded.includes(selected) || busy || disabled} onClick={async () => {
      setBusy(true);
      setError("");
      try { await onChoose(selected); setSelected(""); }
      catch (error) { setError((error as Error).message); }
      finally { setBusy(false); }
    }}>{action}</button>
    {error && <p role="alert">{error}</p>}
  </div>;
}
