import { approximateCoordinate, parseLocationMessage } from "../../../../shared/locationPrivacy";
import { ApprovedPhotoPicker } from "../../app/ApprovedPhotoPicker";
import { ReportProfileMediaButton } from "../../app/MemberPanels";
import type { apiClient, Session } from "../../app/api";
import { googlePlayEdition } from "../../app/edition";
import { Icon } from "../../app/Icon";
import { peekReply, clearReply } from "../../app/replyDraft";
import { Sheet } from "../../app/Sheet";
import { displayNameForIdentity, isAnonymousIdentity } from "../../../../shared/identity";
import React, { useEffect, useMemo, useRef, useState } from "react";

import type { ChatKind, ChatMediaAttachment, ChatMessage, ServiceError } from "./chat.types";

const FIRE_SIGNAL_TEXT = "FIRE_SIGNAL|1";

export type ChatApiClient = Readonly<{
  sendMessage(chatKind: ChatKind, toKey: string, text: string, media?: ChatMediaAttachment): Promise<ChatMessage>;
  initiateMediaUpload(mimeType: string, sizeBytes: number): Promise<{ objectKey: string; uploadUrl: string }>;
  uploadToSignedUrl(uploadUrl: string, file: Blob, mimeType: string): Promise<void>;
  getMediaUrl(objectKey: string): Promise<string>;
}>;

function formatTime(ms: number): string {
  const d = new Date(ms);
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function parseLocationPayload(text: string): { lat: number; lng: number; link: string } | null {
  const point = parseLocationMessage(text);
  return point ? { ...point, link: `https://maps.google.com/?q=${point.lat},${point.lng}` } : null;
}

function displayMessageText(text: string): string {
  const visibleText = text.replace(/^Automatic replies are on for this conversation\.\r?\n\r?\n/, "");
  return visibleText.trim() === FIRE_SIGNAL_TEXT ? "I'm into you" : visibleText;
}

function renderMessageText(text: string): React.ReactNode {
  const visibleText = displayMessageText(text);
  if (text.trim() === FIRE_SIGNAL_TEXT) return <><Icon name="flame" active /> {visibleText}</>;
  const match = /^Photo: (https:\/\/\S+)$/.exec(visibleText);
  if (!match) return displayMessageText(text);
  try {
    const url = new URL(match[1]);
    if (url.protocol !== "https:" || url.username || url.password) return displayMessageText(text);
    return <>Photo: <a href={url.href} target="_blank" rel="noopener noreferrer">{url.hostname}</a></>;
  } catch {
    return displayMessageText(text);
  }
}

function fallbackAuthorLabel(actorKey: string): string {
  const trimmed = actorKey.trim();
  if (isAnonymousIdentity(trimmed)) return "Anon";
  if (trimmed.startsWith("user:")) {
    const id = trimmed.slice("user:".length).trim();
    return id ? `User ${id.slice(0, 8)}` : "User";
  }
  if (trimmed.startsWith("spot:")) {
    return "Spot";
  }
  return trimmed || "Member";
}

export function ChatWindow({
  readReceipts = false,
  chatKind,
  peerKey,
  currentUserKey,
  messages,
  client,
  title,
  peerSummary,
  thirdParty,
  edgeToEdge,
  showHeader,
  fillHeight,
  presentation,
  allowAttachments=!googlePlayEdition,
  reviewedPhotos,
  authorLabelForKey
}: Readonly<{
  allowAttachments?:boolean;
  reviewedPhotos?: { api: ReturnType<typeof apiClient>; session: Session };
  readReceipts?: boolean;
  chatKind: ChatKind;
  peerKey: string;
  currentUserKey: string;
  messages: ReadonlyArray<ChatMessage>;
  client: ChatApiClient;
  title: string;
  peerSummary?: Readonly<{ displayName: string; avatarUrl?: string }>;
  thirdParty?: Readonly<{
    candidates: ReadonlyArray<{ key: string; label: string }>;
    selectedKey: string;
    onSelect(key: string): void;
    onAdd(): void;
    disabled?: boolean;
  }>;
  edgeToEdge?: boolean;
  showHeader?: boolean;
  fillHeight?: boolean;
  presentation?: "chat" | "board";
  authorLabelForKey?: (actorKey: string) => string;
}>): React.ReactElement {
  const [draft, setDraft] = useState<string>("");
  const [lastError, setLastError] = useState<string | null>(null);
  const [sending, setSending] = useState<boolean>(false);
  const [mediaUrlsByKey, setMediaUrlsByKey] = useState<Record<string, string>>({});
  const mediaUrlsByKeyRef = useRef(mediaUrlsByKey);
  mediaUrlsByKeyRef.current = mediaUrlsByKey;
  const [recording, setRecording] = useState<boolean>(false);
  const [videoRecording, setVideoRecording] = useState<boolean>(false);
  const [actionsOpen, setActionsOpen] = useState<boolean>(false);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recorderFailedRef = useRef(false);
  const voiceStreamRef = useRef<MediaStream | null>(null);
  const captureRevision = useRef(0);
  const capturePending = useRef(false);
  const [photoPreview, setPhotoPreview] = useState<{ file: File; url: string } | null>(null);
  useEffect(() => () => {
    if (photoPreview) URL.revokeObjectURL(photoPreview.url);
  }, [photoPreview]);
  const recordChunksRef = useRef<Blob[]>([]);
  const videoRecorderRef = useRef<MediaRecorder | null>(null);
  const videoRecorderFailedRef = useRef(false);
  const videoChunksRef = useRef<Blob[]>([]);
  const videoStreamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const videoInputRef = useRef<HTMLInputElement | null>(null);
  const isEdgeToEdge = edgeToEdge === true;
  const headerVisible = showHeader !== false;
  const fixedComposer = isEdgeToEdge && fillHeight === true;
  const boardMode = presentation === "board";

  const messageList = useRef<HTMLDivElement>(null);
  const followLatest = useRef(true);
  const sorted = useMemo(() => [...messages].sort((a, b) => a.createdAtMs - b.createdAtMs), [messages]);
  useEffect(() => { if (followLatest.current && messageList.current) messageList.current.scrollTop = messageList.current.scrollHeight; }, [sorted.length]);
  const mediaObjectKeys = useMemo(
    () =>
      Array.from(
        new Set(
          sorted
            .map((m) => m.media?.objectKey)
            .filter((k): k is string => typeof k === "string" && k.trim().length > 0)
        )
      ),
    [sorted]
  );

  const reviewToken = reviewedPhotos?.session.sessionToken;
  const reviewedBlobUrls = useRef(new Map<string, string>());
  useEffect(() => () => {
    const revokedKeys = Array.from(reviewedBlobUrls.current.keys());
    for (const url of reviewedBlobUrls.current.values()) URL.revokeObjectURL(url);
    reviewedBlobUrls.current.clear();
    if (revokedKeys.length) {
      const next = { ...mediaUrlsByKeyRef.current };
      for (const key of revokedKeys) delete next[key];
      mediaUrlsByKeyRef.current = next;
      setMediaUrlsByKey(next);
    }
  }, [reviewToken, peerKey]);
  useEffect(() => {
    if (!reviewToken) return;
    const visibleKeys = new Set(mediaObjectKeys);
    const removed: string[] = [];
    for (const [key, url] of reviewedBlobUrls.current) {
      if (visibleKeys.has(key)) continue;
      URL.revokeObjectURL(url);
      reviewedBlobUrls.current.delete(key);
      removed.push(key);
    }
    if (removed.length) setMediaUrlsByKey(previous => {
      const next = { ...previous };
      for (const key of removed) delete next[key];
      return next;
    });
  }, [mediaObjectKeys, reviewToken]);

  useEffect(() => {
    let cancelled = false;
    async function loadMissingMediaUrls(): Promise<void> {
      for (const key of mediaObjectKeys) {
        if (cancelled) return;
        if (mediaUrlsByKeyRef.current[key]) continue;
        try {
          let url = await client.getMediaUrl(key);
          if (reviewToken && (key.startsWith("review-photo:") || key.startsWith("review-chat-"))) {
            const response = await fetch(url, { headers: { "x-session-token": reviewToken }, cache: "no-store" });
            if (!response.ok) continue;
            const blob = await response.blob();
            if (cancelled) return;
            url = URL.createObjectURL(blob);
            reviewedBlobUrls.current.set(key, url);
          }
          if (cancelled) return;
          setMediaUrlsByKey((prev) => ({ ...prev, [key]: url }));
        } catch {
          // Keep message visible even if media URL resolution fails.
        }
      }
    }
    void loadMissingMediaUrls();
    return () => {
      cancelled = true;
    };
  }, [client, mediaObjectKeys, reviewToken]);

  const [replyQuote,setReplyQuote]=useState(()=>peekReply(peerKey));
  useEffect(()=>{
    const queued = peekReply(peerKey);
    clearReply(peerKey);
    setReplyQuote(queued);
    const reply=(event:Event)=>{const detail=(event as CustomEvent<{peerKey:string;quote:string}>).detail;if(detail.peerKey===peerKey){setReplyQuote(detail.quote);clearReply(peerKey);}};
    window.addEventListener("rd:compose-reply",reply);
    return()=>window.removeEventListener("rd:compose-reply",reply);
  },[peerKey]);
  const [reviewedPhotoOpen, setReviewedPhotoOpen] = useState(false);
  const [reviewedClipOpen, setReviewedClipOpen] = useState(false);
  const [failedMessage, setFailedMessage] = useState<{text:string; media?:ChatMediaAttachment; chatKind: ChatKind; peerKey: string; sessionKey: string} | null>(null);
  const conversationScope = `${currentUserKey}|${chatKind}|${peerKey}`;
  const conversationScopeRef = useRef(conversationScope);
  conversationScopeRef.current = conversationScope;
  useEffect(() => {
    setFailedMessage(null);
    setLastError(null);
    setReplyQuote(peekReply(peerKey));
  }, [chatKind, peerKey]);
  async function onSend(media?: ChatMediaAttachment, retryText?: string): Promise<void> {
    const draftText=draft.trim();
    const isRetry = retryText !== undefined;
    const text = retryText ?? (replyQuote && (draftText || media) ? `Reply to “${replyQuote}”\n\n${draftText}` : draftText);
    if (text.length === 0 && !media) return;
    setSending(true);
    setLastError(null);
    try {
      await client.sendMessage(chatKind, peerKey, text, media);
      if (conversationScopeRef.current === conversationScope && !isRetry) {
        setDraft(current => current.trim() === draftText ? "" : current);
        setReplyQuote("");
      }
      if (conversationScopeRef.current === conversationScope) setFailedMessage(null);
    } catch (e) {
      const err = e as ServiceError;
      if (conversationScopeRef.current === conversationScope) setFailedMessage({text, media, chatKind, peerKey, sessionKey: currentUserKey});
      if (conversationScopeRef.current === conversationScope) setLastError(typeof err?.message === "string" ? err.message : "Message rejected.");
    } finally {
      setSending(false);
    }
  }

  async function sendSelectedFile(file: File): Promise<void> {
    setSending(true);
    setLastError(null);
    try {
      const init = await client.initiateMediaUpload(file.type || "application/octet-stream", file.size);
      await client.uploadToSignedUrl(init.uploadUrl, file, file.type || "application/octet-stream");
      const kind: ChatMediaAttachment["kind"] = file.type.startsWith("image/")
        ? "image"
        : file.type.startsWith("video/")
          ? "video"
          : "audio";
      const media: ChatMediaAttachment = {
        kind,
        objectKey: init.objectKey,
        mimeType: file.type || "application/octet-stream"
      };
      await onSend(media);
    } catch (e) {
      const err = e as ServiceError;
      setLastError(typeof err?.message === "string" ? err.message : "Upload rejected.");
      setSending(false);
    }
  }

  async function onAttachFile(e: React.ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/") && !file.type.startsWith("video/") && !file.type.startsWith("audio/")) {
      setLastError("Only image, video, or audio files are supported.");
      return;
    }
    await sendSelectedFile(file);
  }

  async function toggleVoiceRecording(): Promise<void> {
    if (recording) {
      recorderRef.current?.stop();
      return;
    }
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== "function") {
      setLastError("Microphone is not available in this browser.");
      return;
    }
    if (capturePending.current) return;
    capturePending.current = true;
    const revision = captureRevision.current;
    let stream: MediaStream | null = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (revision !== captureRevision.current) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      const recorder = new MediaRecorder(stream);
      voiceStreamRef.current = stream;
      recordChunksRef.current = [];
      recorderFailedRef.current = false;
      recorderRef.current = recorder;
      recorder.ondataavailable = (evt: BlobEvent) => {
        if (evt.data.size > 0) recordChunksRef.current.push(evt.data);
      };
      recorder.onerror = () => {
        recorderFailedRef.current = true;
        if (revision === captureRevision.current) setLastError("Voice recording failed. Nothing was sent.");
      };
      recorder.onstop = () => {
        const blob = new Blob(recordChunksRef.current, { type: recorder.mimeType || "audio/webm" });
        const file = new File([blob], `voice-${Date.now()}.webm`, { type: recorder.mimeType || "audio/webm" });
        if (!recorderFailedRef.current && revision === captureRevision.current && blob.size) void sendSelectedFile(file);
        for (const track of voiceStreamRef.current?.getTracks() ?? []) track.stop();
        voiceStreamRef.current = null;
        recorderRef.current = null;
        recorderFailedRef.current = false;
        setRecording(false);
      };
      recorder.start();
      setRecording(true);
    } catch (e) {
      for (const track of stream?.getTracks() ?? []) track.stop();
      if (revision !== captureRevision.current) return;
      const err = e as ServiceError;
      setLastError(typeof err?.message === "string" ? err.message : "Unable to record voice.");
      setRecording(false);
    } finally {
      if (revision === captureRevision.current) capturePending.current = false;
    }
  }

  function previewPhoto(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file?.type.startsWith("image/")) return;
    setPhotoPreview({ file, url: URL.createObjectURL(file) });
  }

  async function toggleVideoRecording(): Promise<void> {
    if (videoRecording) {
      videoRecorderRef.current?.stop();
      return;
    }
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== "function") {
      videoInputRef.current?.click();
      return;
    }
    setLastError(null);
    if (capturePending.current) return;
    capturePending.current = true;
    const revision = captureRevision.current;
    let stream: MediaStream | null = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: true });
      if (revision !== captureRevision.current) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      const recorder = new MediaRecorder(stream);
      videoStreamRef.current = stream;
      videoChunksRef.current = [];
      videoRecorderFailedRef.current = false;
      videoRecorderRef.current = recorder;
      recorder.ondataavailable = (evt: BlobEvent) => {
        if (evt.data.size > 0) videoChunksRef.current.push(evt.data);
      };
      recorder.onerror = () => {
        videoRecorderFailedRef.current = true;
        if (revision === captureRevision.current) setLastError("Video recording failed. Nothing was sent.");
      };
      recorder.onstop = () => {
        const mimeType = recorder.mimeType || "video/webm";
        const blob = new Blob(videoChunksRef.current, { type: mimeType });
        const file = new File([blob], `video-${Date.now()}.webm`, { type: mimeType });
        if (!videoRecorderFailedRef.current && revision === captureRevision.current && blob.size) void sendSelectedFile(file);
        if (videoStreamRef.current) {
          for (const track of videoStreamRef.current.getTracks()) track.stop();
        }
        videoStreamRef.current = null;
        videoRecorderRef.current = null;
        videoRecorderFailedRef.current = false;
        setVideoRecording(false);
      };
      recorder.start();
      setVideoRecording(true);
    } catch (e) {
      for (const track of stream?.getTracks() ?? []) track.stop();
      if (revision !== captureRevision.current) return;
      const err = e as ServiceError;
      setLastError(typeof err?.message === "string" ? err.message : "Unable to record video.");
      setVideoRecording(false);
    } finally {
      if (revision === captureRevision.current) capturePending.current = false;
    }
  }

  async function sendLocation(): Promise<void> {
    if (!navigator.geolocation) {
      setLastError("Geolocation is not available in this browser.");
      return;
    }
    setSending(true);
    setLastError(null);
    try {
      const pos = await new Promise<GeolocationPosition>((resolve, reject) => {
        navigator.geolocation.getCurrentPosition(resolve, reject, { enableHighAccuracy: false, timeout: 12000, maximumAge: 30000 });
      });
      const lat = approximateCoordinate(pos.coords.latitude);
      const lng = approximateCoordinate(pos.coords.longitude);
      const text = `LOCATION|${lat}|${lng}`;
      await client.sendMessage(chatKind, peerKey, text);
    } catch (e) {
      const err = e as ServiceError;
      setLastError(typeof err?.message === "string" ? err.message : "Unable to send location.");
    } finally {
      setSending(false);
    }
  }

  useEffect(() => {
    setPhotoPreview(null);
    setRecording(false);
    setVideoRecording(false);
    return () => {
      captureRevision.current++;
      capturePending.current = false;
      for (const ref of [recorderRef, videoRecorderRef]) {
        const recorder = ref.current;
        if (recorder) {
          recorder.onstop = null;
          recorder.ondataavailable = null;
          if (recorder.state !== "inactive") recorder.stop();
        }
        ref.current = null;
      }
      for (const ref of [voiceStreamRef, videoStreamRef]) {
        for (const track of ref.current?.getTracks() ?? []) track.stop();
        ref.current = null;
      }
      recordChunksRef.current = [];
      videoChunksRef.current = [];
    };
  }, [chatKind, peerKey, currentUserKey]);

  return (
    <section
      className={`rd-chat-window ${boardMode ? "is-board" : "is-direct-chat"} ${allowAttachments || reviewedPhotos ? "" : "is-text-only"}`}
      aria-label="Chat"
      style={{
        background: isEdgeToEdge ? "transparent" : "#000000",
        color: "#FFFFFF",
        fontFamily: "Montserrat, sans-serif",
        padding: isEdgeToEdge ? 0 : 16,
        display: "grid",
        gap: isEdgeToEdge ? 0 : 12,
        gridTemplateRows: headerVisible ? "auto auto 1fr auto" : "1fr auto",
        minHeight: fillHeight ? "calc(100dvh - 196px)" : undefined
      }}
    >
      {headerVisible ? (
        <header
          style={{
            height: 56,
            display: "grid",
            alignItems: "center",
            background: "#000000"
          }}
        >
          <div style={{ textAlign: "center", fontSize: 20, fontWeight: 600 }}>{title}</div>
          {peerSummary ? (
            <div
              style={{
                marginTop: 4,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                gap: 8,
                color: "#e8b8bf",
                fontSize: 13
              }}
            >
              <span>Chat with:</span>
              {peerSummary.avatarUrl ? (
                <img
                  src={peerSummary.avatarUrl}
                  alt={`${displayNameForIdentity(peerKey, peerSummary.displayName)} avatar`}
                  style={{ width: 24, height: 24, borderRadius: "50%", objectFit: "cover", border: "1px solid rgba(255,138,150,0.8)" }}
                />
              ) : (
                <span
                  aria-hidden
                  style={{
                    width: 24,
                    height: 24,
                    borderRadius: "50%",
                    border: "1px solid rgba(255,138,150,0.8)",
                    background: "rgba(255,255,255,0.08)"
                  }}
                />
              )}
              <span style={{ color: "#fff", fontWeight: 600 }}>{displayNameForIdentity(peerKey, peerSummary.displayName)}</span>
            </div>
          ) : null}
          <div style={{ textAlign: "center", fontSize: 12, color: "#AAAAAA" }}>
            {chatKind === "cruise" ? "CRUISE CHAT (EPHEMERAL)" : "DATE CHAT (PERSISTENT)"}
          </div>
        </header>
      ) : null}

      {lastError ? (
        <div
          role="alert"
          aria-live="polite"
          style={{
            background: "#111111",
            border: "2px solid #C00000",
            borderRadius: 8,
            padding: 12,
            color: "#F22F2F",
            fontSize: 14,
            lineHeight: 1.4
          }}
        >
          {lastError}{failedMessage && `${failedMessage.sessionKey}|${failedMessage.chatKind}|${failedMessage.peerKey}` === conversationScope ? <button type="button" className="rd-btn" disabled={sending} onClick={() => void onSend(failedMessage.media, failedMessage.text)}>Retry message</button> : null}
        </div>
      ) : null}

      <div
        ref={messageList}
        onScroll={() => { const list=messageList.current; if (list) followLatest.current=list.scrollHeight-list.scrollTop-list.clientHeight<80; }}
        className="rd-chat-messages"
        aria-label="Messages"
        style={{
          background: isEdgeToEdge ? "#09090b" : "#111111",
          border: isEdgeToEdge ? "none" : "2px solid #C00000",
          borderRadius: isEdgeToEdge ? 0 : 8,
          padding: 12,
          display: "flex",
          flexDirection: "column",
          gap: 12,
          minHeight: isEdgeToEdge ? 0 : 320,
          paddingBottom: fixedComposer ? 148 : 12,
          overflowY: "auto"
        }}
      >
        {sorted.length === 0 ? (
          <div style={{ color: "#AAAAAA", fontSize: 14, lineHeight: 1.4 }}>{boardMode ? "No posts yet." : "Say hello. A good conversation starts with you."}</div>
        ) : (
          sorted.map((m) => {
            const mine = m.fromKey === currentUserKey;
            const location = parseLocationPayload(m.text ?? "");
            const bubbleBg = boardMode ? "rgba(22,22,28,0.96)" : mine ? "#C00000" : "#444444";
            const rowAlign: React.CSSProperties = boardMode ? { alignItems: "stretch" } : mine ? { alignItems: "flex-end" } : { alignItems: "flex-start" };
            const author = isAnonymousIdentity(m.fromKey) ? "Anon" : authorLabelForKey ? authorLabelForKey(m.fromKey) : fallbackAuthorLabel(m.fromKey);
            return (
              <div key={m.messageId} style={{ display: "flex", flexDirection: "column", gap: 4, width: "100%", ...rowAlign }}>
                {boardMode ? (
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, color: "#cfd4de", fontSize: 12 }}>
                    <span style={{ fontWeight: 700, color: "#ffffff" }}>{author}</span>
                    <span>{new Date(m.createdAtMs).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</span>
                  </div>
                ) : null}
                {location ? (
                  <div className="rd-chat-location" style={{ background: bubbleBg }}>
                    <span>Shared location</span>
                    <iframe
                      title="Google Maps location preview"
                      src={`https://www.google.com/maps?q=${location.lat},${location.lng}&z=14&output=embed`}
                      loading="lazy"
                      referrerPolicy="no-referrer-when-downgrade"
                    />
                    <a href={location.link} target="_blank" rel="noreferrer">Open in Google Maps</a>
                  </div>
                ) : null}
                {!location || m.media ? <div
                  className="rd-chat-bubble"
                  style={{
                    background: bubbleBg,
                    color: "#FFFFFF",
                    borderRadius: boardMode ? 12 : 18,
                    border: boardMode ? "1px solid rgba(255,255,255,0.08)" : "none",
                    padding: boardMode ? "10px 12px" : "8px 12px",
                    width: "auto",
                    maxWidth: boardMode ? "100%" : "80%",
                    fontSize: boardMode ? 15 : 16,
                    lineHeight: 1.4,
                    whiteSpace: "pre-wrap",
                    overflowWrap: "anywhere",
                    wordBreak: "break-word"
                  }}
                >
                  {m.text && !location ? <div style={{ marginBottom: m.media ? 8 : 0 }}>{renderMessageText(m.text)}</div> : null}
                  {m.media ? (
                    <div>
                      {m.media.kind === "image" ? (
                        <img
                          src={mediaUrlsByKey[m.media.objectKey]}
                          alt="Shared"
                          style={{ width: "100%", maxWidth: 260, borderRadius: 10, border: "1px solid rgba(255,255,255,0.18)" }}
                        />
                      ) : null}
                      {m.media.kind === "video" ? (
                        <video
                          controls
                          playsInline
                          src={mediaUrlsByKey[m.media.objectKey]}
                          style={{ width: "100%", maxWidth: 320, borderRadius: 10, background: "#000" }}
                        />
                      ) : null}
                      {m.media.kind === "audio" ? (
                        <audio controls src={mediaUrlsByKey[m.media.objectKey]} style={{ width: "100%", maxWidth: 260 }} />
                      ) : null}
                    </div>
                  ) : null}
                </div> : null}
                {reviewedPhotos && !mine && m.media?.kind === "image" && m.media.objectKey.startsWith("review-photo:") &&
                  <ReportProfileMediaButton {...reviewedPhotos} mediaId={m.media.objectKey.slice("review-photo:".length)} video={false}
                    reportPath="/chat/media/report" context={{ chatKind, messageId: m.messageId, peerKey }} />}
                {reviewedPhotos && !mine && (m.media?.kind === "video" || m.media?.kind === "audio") && m.media.objectKey.startsWith("review-chat-") &&
                  <ReportProfileMediaButton {...reviewedPhotos} mediaId={m.media.objectKey.split(":")[1]} video={m.media.kind === "video"}
                    reportPath="/chat/media/report" context={{ chatKind, messageId: m.messageId, peerKey }} labelOverride="Report this media" />}
                {reviewedPhotos && !mine && !m.media && m.text && m.text !== "Message unavailable while under safety review." &&
                  <ReportProfileMediaButton {...reviewedPhotos} mediaId={m.messageId} video={false} labelOverride="Report message"
                    reportPath="/report/message" context={{ chatKind, messageId: m.messageId, targetKey: m.fromKey }} />}
                {!boardMode ? <time className="rd-chat-time" dateTime={new Date(m.createdAtMs).toISOString()}>{formatTime(m.createdAtMs)}</time> : null}
                {!boardMode ? <button type="button" className="rd-message-reply" aria-label="Reply to message" onClick={()=>setReplyQuote(m.media ? `${m.media.kind === "image" ? "Photo" : m.media.kind === "video" ? "Video" : "Voice message"}${m.text ? `: ${m.text.slice(0,120)}` : ""}` : location ? "Shared location" : displayMessageText(m.text).slice(0,180))}>Reply</button> : null}
                {mine && !boardMode ? (
                  <div style={{ fontSize: 10, color: "#ff99a3" }}>
                    {readReceipts && typeof m.readAtMs === "number" ? "Read" : typeof m.deliveredAtMs === "number" ? "Delivered" : ""}
                  </div>
                ) : null}
              </div>
            );
          })
        )}
      </div>

      {sending ? <div role="status" className="rd-sending-status">Sending…</div> : null}
      {replyQuote ? <div className="rd-reply-composer"><div><small>Replying to</small><p>{replyQuote}</p></div><button className="rd-btn" aria-label="Cancel reply" onClick={()=>setReplyQuote("")}>×</button></div> : null}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void onSend();
        }}
        className="rd-chat-composer" aria-label="Message input"
        style={{
          background: isEdgeToEdge ? "linear-gradient(180deg, rgba(96,0,12,0.96), rgba(58,0,8,0.98))" : "#111111",
          border: isEdgeToEdge ? "none" : "2px solid #C00000",
          borderRadius: isEdgeToEdge ? 0 : 8,
          padding: 12,
          display: "grid",
          gridTemplateColumns: "1fr auto auto",
          gap: 12,
          alignItems: "start",
          position: fixedComposer ? "fixed" : "static",
          left: fixedComposer ? 0 : undefined,
          right: fixedComposer ? 0 : undefined,
          bottom: fixedComposer ? "calc(env(safe-area-inset-bottom, 0px) + 66px)" : undefined,
          zIndex: fixedComposer ? 45 : undefined
        }}
      >
        <label style={{ display: "grid" }}>
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Type a message"
            disabled={sending}
            style={{
              width: "100%",
              background: "#111111",
              color: "#FFFFFF",
              border: "2px solid #444444",
              borderRadius: 8,
              padding: "10px 12px",
              fontSize: 16,
              lineHeight: 1.4,
              outline: "none"
            }}
            aria-label={boardMode ? "Write a post" : "Message text"}
          />
        </label>
        {reviewedPhotos && <button className="rd-btn" type="button" disabled={sending} onClick={() => setReviewedPhotoOpen(true)}>Photo</button>}
        {reviewedPhotos && reviewedPhotoOpen && <Sheet title="Send an approved photo" onClose={() => setReviewedPhotoOpen(false)}>
          <ApprovedPhotoPicker {...reviewedPhotos} destination="chat-photo" action="Send photo" disabled={sending} onChoose={async id => {
            setReviewedPhotoOpen(false);
            await onSend({ kind: "image", objectKey: `review-photo:${id}`, mimeType: "image/jpeg" });
          }} />
        </Sheet>}
        {reviewedPhotos && <button className="rd-btn" type="button" disabled={sending} onClick={() => setReviewedClipOpen(true)}>Clip</button>}
        {reviewedPhotos && reviewedClipOpen && <Sheet title="Send an approved clip" onClose={() => setReviewedClipOpen(false)}>
          <ApprovedPhotoPicker {...reviewedPhotos} destination="chat-video" action="Send video" disabled={sending} onChoose={async id => {
            setReviewedClipOpen(false);
            await onSend({ kind: "video", objectKey: `review-chat-video:${id}`, mimeType: "video/mp4" });
          }} />
          <ApprovedPhotoPicker {...reviewedPhotos} destination="chat-audio" action="Send audio" disabled={sending} onChoose={async id => {
            setReviewedClipOpen(false);
            await onSend({ kind: "audio", objectKey: `review-chat-audio:${id}`, mimeType: "audio/mp4" });
          }} />
        </Sheet>}
        {photoPreview && <Sheet title="Review photo" onClose={() => setPhotoPreview(null)}>
          <img src={photoPreview.url} alt="Photo to send" style={{ maxWidth: "100%", maxHeight: "50vh", objectFit: "contain" }} />
          <button type="button" className="rd-btn" onClick={() => setPhotoPreview(null)}>Discard</button>
          <button type="button" className="rd-btn primary" disabled={sending} onClick={() => {
            const { file } = photoPreview;
            setPhotoPreview(null);
            void sendSelectedFile(file);
          }}>Send photo</button>
        </Sheet>}
        <div style={{ position: "relative",display:allowAttachments?"block":"none" }}>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*,video/*,audio/*"
            disabled={sending}
            onChange={(e) => void onAttachFile(e)}
            style={{ display: "none" }}
          />
          <input
            ref={photoInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            disabled={sending}
            onChange={previewPhoto}
            style={{ display: "none" }}
          />
          <input
            ref={videoInputRef}
            type="file"
            accept="video/*"
            capture="environment"
            disabled={sending}
            onChange={(e) => void onAttachFile(e)}
            style={{ display: "none" }}
          />
          <button
            type="button"
            disabled={sending}
            onClick={() => setActionsOpen((v) => !v)}
            style={{
              background: "rgba(0,0,0,0.45)",
              border: "1px solid rgba(255,255,255,0.12)",
              borderRadius: 8,
              padding: "8px 10px",
              display: "grid",
              placeItems: "center",
              cursor: sending ? "not-allowed" : "pointer",
              color: "#ff8e99",
              fontWeight: 700,
              height: 44,
              minWidth: 44
            }}
            aria-label="More actions"
          >
            +
          </button>
          {actionsOpen && allowAttachments ? (
            <Sheet title="Conversation actions" onClose={() => setActionsOpen(false)}><div className="rd-conversation-actions">
              <button
                type="button"
                disabled={sending}
                onClick={() => {
                  setActionsOpen(false);
                  photoInputRef.current?.click();
                }}
                style={{
                  background: "rgba(0,0,0,0.6)",
                  color: "#ff8e99",
                  border: "1px solid rgba(255,255,255,0.18)",
                  borderRadius: 8,
                  padding: "8px 10px",
                  fontSize: 13,
                  fontWeight: 700
                }}
              >
                Take Photo
              </button>
              <button
                type="button"
                disabled={sending}
                onClick={() => {
                  void toggleVideoRecording();
                }}
                style={{
                  background: videoRecording ? "#ff2136" : "rgba(0,0,0,0.6)",
                  color: "#fff",
                  border: "1px solid rgba(255,255,255,0.18)",
                  borderRadius: 8,
                  padding: "8px 10px",
                  fontSize: 13,
                  fontWeight: 700
                }}
              >
                {videoRecording ? "Stop Video" : "Record Video"}
              </button>
              <button
                type="button"
                disabled={sending}
                onClick={() => {
                  setActionsOpen(false);
                  fileInputRef.current?.click();
                }}
                style={{
                  background: "rgba(0,0,0,0.6)",
                  color: "#ff8e99",
                  border: "1px solid rgba(255,255,255,0.18)",
                  borderRadius: 8,
                  padding: "8px 10px",
                  fontSize: 13,
                  fontWeight: 700
                }}
              >
                Choose Media
              </button>
              <button
                type="button"
                disabled={sending}
                onClick={() => {
                  setActionsOpen(false);
                  void toggleVoiceRecording();
                }}
                style={{
                  background: recording ? "#ff2136" : "rgba(0,0,0,0.6)",
                  color: "#fff",
                  border: "1px solid rgba(255,255,255,0.18)",
                  borderRadius: 8,
                  padding: "8px 10px",
                  fontSize: 13,
                  fontWeight: 700
                }}
              >
                {recording ? "Stop Voice" : "Record Voice"}
              </button>
              <button
                type="button"
                disabled={sending}
                onClick={() => {
                  setActionsOpen(false);
                  void sendLocation();
                }}
                style={{
                  background: "rgba(0,0,0,0.6)",
                  color: "#ff8e99",
                  border: "1px solid rgba(255,255,255,0.18)",
                  borderRadius: 8,
                  padding: "8px 10px",
                  fontSize: 13,
                  fontWeight: 700
                }}
              >
                Send Location
              </button>
              {thirdParty ? (
                <div style={{ display: "grid", gap: 8, borderTop: "1px solid rgba(255,255,255,0.1)", paddingTop: 8 }}>
                  <select
                    value={thirdParty.selectedKey}
                    onChange={(e) => thirdParty.onSelect(e.target.value)}
                    disabled={thirdParty.disabled || thirdParty.candidates.length === 0}
                    style={{
                      background: "#0b0d12",
                      color: "#fff",
                      border: "1px solid rgba(255,58,77,0.62)",
                      borderRadius: 10,
                      padding: "8px 10px",
                      width: "100%",
                      textOverflow: "ellipsis"
                    }}
                    aria-label="Add previous contact to group"
                  >
                    {thirdParty.candidates.length === 0 ? <option value="">No previous contacts</option> : null}
                    {thirdParty.candidates.map((candidate) => (
                      <option key={candidate.key} value={candidate.key}>
                        {candidate.label}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => {
                      thirdParty.onAdd();
                      setActionsOpen(false);
                    }}
                    disabled={thirdParty.disabled || thirdParty.candidates.length === 0 || !thirdParty.selectedKey}
                    style={{
                      background: "rgba(0,0,0,0.6)",
                      color: "#ff8e99",
                      border: "1px solid rgba(255,58,77,0.62)",
                      borderRadius: 10,
                      padding: "8px 10px",
                      fontWeight: 700
                    }}
                  >
                    Add Third User
                  </button>
                </div>
              ) : null}
            </div></Sheet>
          ) : null}
        </div>
        <button
          type="submit"
          disabled={sending}
          style={{
            background: sending ? "#333333" : "#C00000",
            color: sending ? "#777777" : "#FFFFFF",
            border: "2px solid #C00000",
            borderRadius: 8,
            padding: "10px 20px",
            fontSize: 16,
            fontWeight: 600,
            cursor: sending ? "not-allowed" : "pointer",
            height: 44
          }}
          aria-label={boardMode ? "Post message" : "Send message"}
        >
          {boardMode ? "POST" : "SEND"}
        </button>
      </form>
    </section>
  );
}
