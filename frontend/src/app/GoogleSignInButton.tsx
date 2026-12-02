import React, { useEffect, useRef, useState } from "react";
import type { apiClient } from "./api";

export type GoogleCredential = Readonly<{ credential: string; nonce: string }>;

type GoogleIdentity = {
  initialize(options: {
    client_id: string;
    nonce: string;
    callback: (response: { credential?: string }) => void;
  }): void;
  renderButton(container: HTMLElement, options: {
    theme: "outline";
    size: "large";
    text: "signin_with" | "signup_with";
    width: string;
  }): void;
};

let scriptLoad: Promise<GoogleIdentity> | undefined;

function loadGoogleIdentity(): Promise<GoogleIdentity> {
  scriptLoad ??= new Promise<GoogleIdentity>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://accounts.google.com/gsi/client";
    script.async = true;
    let settled = false;
    const deadline = window.setTimeout(() => failed(), 10_000);
    const failed = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(deadline);
      script.remove();
      reject(new Error("Google sign-in is temporarily unavailable."));
    };
    script.onerror = failed;
    script.onload = () => {
      if (settled) return;
      const identity = (window as Window & { google?: { accounts?: { id?: GoogleIdentity } } }).google?.accounts?.id;
      if (identity) resolve(identity);
      else failed();
      if (identity) {
        settled = true;
        window.clearTimeout(deadline);
      }
    };
    document.head.append(script);
  }).catch(error => {
    scriptLoad = undefined;
    throw error;
  });
  return scriptLoad;
}

export function GoogleSignInButton({ api, register = false, disabled, onCredential }: {
  api: ReturnType<typeof apiClient>;
  register?: boolean;
  disabled: boolean;
  onCredential: (credential: GoogleCredential) => Promise<boolean> | boolean;
}): React.ReactElement {
  const container = useRef<HTMLDivElement>(null);
  const action = useRef({ disabled, onCredential });
  action.current = { disabled, onCredential };
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<"hidden" | "ready" | "failed">("hidden");

  useEffect(() => {
    const host = container.current;
    if (!host) return;
    let active = true;
    let submitted = false;
    let resizeObserver: ResizeObserver | undefined;

    async function renderButton() {
      if (!host) return;
      try {
        const challenge = await api.getGoogleSignInChallenge();
        if (!active) return;
        if (!challenge) {
          setStatus("hidden");
          return;
        }
        const google = await loadGoogleIdentity();
        if (!active) return;
        google.initialize({
          client_id: challenge.clientId,
          nonce: challenge.nonce,
          callback: ({ credential }) => {
            if (!active || submitted || action.current.disabled || !credential) return;
            submitted = true;
            void Promise.resolve(action.current.onCredential({ credential, nonce: challenge.nonce })).then(complete => {
              if (active && !complete) setAttempt(value => value + 1);
            });
          }
        });
        let renderedWidth = 0;
        const renderAtCurrentWidth = () => {
          const width = Math.min(host.clientWidth, 400);
          if (!active || width === 0 || width === renderedWidth) return;
          renderedWidth = width;
          host.replaceChildren();
          google.renderButton(host, {
            theme: "outline",
            size: "large",
            text: register ? "signup_with" : "signin_with",
            width: String(width)
          });
        };
        renderAtCurrentWidth();
        resizeObserver = new ResizeObserver(renderAtCurrentWidth);
        resizeObserver.observe(host);
        setStatus("ready");
      } catch {
        if (active) setStatus("failed");
      }
    }

    void renderButton();
    return () => {
      active = false;
      resizeObserver?.disconnect();
      host.replaceChildren();
    };
  }, [api, attempt, register]);

  return (
    <div style={{ marginBlock: status === "hidden" ? 0 : 12 }}>
      <div className="rd-google-button" ref={container} hidden={status === "failed" || disabled} />
      {status === "failed" && <div role="status">
        <span>Google sign-in is temporarily unavailable. </span>
        <button type="button" className="rd-btn" disabled={disabled} onClick={() => setAttempt(value => value + 1)}>Retry</button>
      </div>}
    </div>
  );
}
