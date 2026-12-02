import React, { useEffect, useRef, useState } from "react";
import { LAUNCH_END_MS } from "../../../shared/plus";
import { apiClient, type PlusStatus, type Session } from "./api";
import { Sheet } from "./Sheet";
type Props={api:ReturnType<typeof apiClient>;session:Session};
export function PromoCodeForm({api,session}:Props){const [code,setCode]=useState(""),[busy,setBusy]=useState(false),[message,setMessage]=useState("");if(!session.userId)return null;
  return <section className="rd-card rd-settings-body"><h2>Have a promo code?</h2><p className="rd-muted">Redeem a gift or launch code here, even if you already have an account. Launch access ends at midnight January 1, 2027, Pacific time.</p><form className="rd-promo-form" onSubmit={e=>{e.preventDefault();setBusy(true);setMessage("");void api.memberRequest<{providerTutorial:boolean}>(session.sessionToken,"/plus/redeem",{code}).then(async()=>{setCode("");const status=await api.getPlus(session.sessionToken);const ending=status.expiresAtMs===undefined?"with no expiry":`through ${new Date(status.expiresAtMs).toLocaleDateString("en-CA",{timeZone:"America/Vancouver",dateStyle:"long"})}`;setMessage(`Plus is unlocked ${ending}. Billing is optional and requires separate consent.`);window.dispatchEvent(new Event("rd:plus-changed"));}).catch(e=>setMessage(e.message)).finally(()=>setBusy(false));}}><label className="rd-field"><span>Promo code</span><input className="rd-input" aria-label="Account promo code" value={code} maxLength={80} onChange={e=>setCode(e.target.value)} autoComplete="off"/></label><button className="rd-btn primary" disabled={busy||!code.trim()}>Redeem code</button></form>{message?<p role="status">{message}</p>:null}</section>;
}
export function BillingSettings({api,session}:Props){const [status,setStatus]=useState<PlusStatus|null>(null),[consent,setConsent]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState("");async function refresh(){try{setStatus(await api.getPlus(session.sessionToken));}catch(e){setError((e as Error).message);}}
  useEffect(()=>{if(session.userId)void refresh();const update=()=>void refresh();window.addEventListener("rd:plus-changed",update);return()=>window.removeEventListener("rd:plus-changed",update);},[api,session.sessionToken]);if(!session.userId)return null;
  const founder = status?.founderRateEligible === true;
  const referral = status?.referralOffer === true;
  const trialEnd = status?.founderTrialEndsAtMs ?? 0;
  const founderTrial = founder && trialEnd > Date.now();
  const price = founder ? "CAD $4.99" : referral ? "CAD $9.99" : "CAD $7.99";
  const billDate = founderTrial ? new Date(trialEnd).toLocaleString("en-CA", { timeZone: "America/Vancouver", dateStyle: "medium", timeStyle: "short" }) + " Pacific" : "";
  const promotional=!founder && !referral && status?.active && status.expiresAtMs===LAUNCH_END_MS,existing=Boolean(status?.subscriptionStatus && !["canceled","incomplete_expired"].includes(status.subscriptionStatus));
  const consentText = referral ? "I authorize CAD $14.99 today for three months, then CAD $9.99/month until I cancel." : <>I authorize {price} monthly until I cancel{founderTrial ? `, starting ${billDate}. No charge today.` : promotional ? ", starting January 1, 2027 (Pacific time). No charge today." : ", starting when I complete checkout."}</>;
  const endpoint = promotional ? "/billing/enroll" : "/billing/checkout";
  const submitLabel = promotional ? "Save payment method & schedule renewal" : referral ? "Continue to referral checkout" : founderTrial ? "Enroll at the founder rate" : `Subscribe for ${price}/month`;
  const canEnroll = !existing && !status?.renewalScheduled && !status?.priority && !(status?.active && status.expiresAtMs===undefined);
  async function run(action:()=>Promise<void>){setBusy(true);setError("");try{await action();}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
  if ((status?.freePlus ?? session.freePlus) !== false) {
    if (!status?.renewalScheduled && !status?.hasBillingAccount) return null;
    return <section className="rd-card rd-settings-body" id="rd-billing-settings">
      <h2>Existing billing</h2>
      {status?.renewalScheduled ? <button className="rd-btn" disabled={busy} onClick={() => void run(async () => {
        await api.memberRequest(session.sessionToken, "/billing/enrollment/cancel", {});
        await refresh();
      })}>Cancel scheduled renewal</button> : null}
      {status?.hasBillingAccount ? <button className="rd-btn" disabled={busy} onClick={() => void run(async () => {
        const portal = await api.manageSubscription(session.sessionToken);
        window.location.assign(portal.url);
      })}>Manage existing subscription in Stripe</button> : null}
      {error ? <p role="alert" className="rd-error">{error}</p> : null}
    </section>;
  }
  return <section className="rd-card rd-settings-body" id="rd-billing-settings"><div className="rd-eyebrow">KEEP YOUR CONNECTIONS OPEN</div><h2>Plus billing</h2><p className="rd-muted">Payment details are entered and stored securely by Stripe. Badehaus X never receives your full card number.</p><dl className="rd-billing-summary"><div><dt>Payment method</dt><dd>{status?.hasPaymentMethod?"Saved in Stripe":"Not saved"}</dd></div><div><dt>Monthly renewal</dt><dd>{status?.autoRenew?"Enabled":"Not enrolled"}</dd></div>{status?.nextBillingAtMs && status.autoRenew?<div><dt>Next scheduled billing</dt><dd>{new Date(status.nextBillingAtMs).toLocaleString("en-CA",{timeZone:"America/Vancouver",dateStyle:"medium",timeStyle:"short"})} Pacific</dd></div>:null}</dl>
    {referral ? <p>Priority referral offer · CAD $14.99 today for three months, then CAD $9.99/month.</p> : null}
    {founderTrial ? <p>Your Founding Member free period ends {billDate}. Enroll to continue at {price}/month.</p> : promotional?<p>Your complimentary Plus lasts through December 31, 2026. Enroll below to schedule CAD $7.99/month starting January 1, 2027, Pacific time.</p>:!status?.active && status?.redeemedPromoCodes?.length?<p>Your complimentary Plus has ended. Subscribe to reactivate it.</p>:null}
    {canEnroll?<><label className="rd-billing-consent"><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)}/><span>{consentText}</span></label><button className="rd-btn primary" disabled={busy||!status?.billingConfigured||!consent} onClick={()=>void run(async()=>{const r=await api.memberRequest<{url:string}>(session.sessionToken,endpoint,{acceptRenewal:true});window.location.assign(r.url);})}>{submitLabel}</button></>:null}
    {status?.active && status.expiresAtMs===undefined && !existing ? <p className="rd-caption">Your current Plus grant does not require monthly enrollment. No renewal charge is scheduled.</p> : null}
    {status?.renewalScheduled?<button className="rd-btn" disabled={busy} onClick={()=>void run(async()=>{await api.memberRequest(session.sessionToken,"/billing/enrollment/cancel",{});await refresh();window.dispatchEvent(new Event("rd:plus-changed"));})}>Cancel scheduled January renewal</button>:null}
    {status?.hasBillingAccount?<button className="rd-btn" disabled={busy} onClick={()=>void run(async()=>{const r=await api.manageSubscription(session.sessionToken);window.location.assign(r.url);})}>Manage payment method or subscription in Stripe</button>:null}
    {status && !status.billingConfigured?<p className="rd-caption">Billing is unavailable until Stripe is connected. No payment method has been collected by this screen.</p>:null}<p className="rd-caption">You can cancel a scheduled renewal here before it starts. Manage an active subscription through Stripe. Charges depend on payment authorization and successful processing; access continues only for paid or complimentary periods.</p><button className="rd-btn" disabled={busy} onClick={()=>void refresh()}>Refresh billing status</button>{error?<p role="alert" className="rd-error">{error}</p>:null}
  </section>;
}
export function AccountNotices({api,session,ready,loginSequence}:{api:Props["api"];session:Session|null;ready:boolean;loginSequence:number}){
  const [status,setStatus]=useState<PlusStatus|null>(null),[dismissed,setDismissed]=useState(false);const seen=useRef(0);
  useEffect(()=>{let active=true;setStatus(null);if(!session?.userId)return;void api.getPlus(session.sessionToken).then(s=>{if(active)setStatus(s);}).catch(()=>{});const update=()=>void api.getPlus(session.sessionToken).then(s=>{if(active){setStatus(s);setDismissed(false);}}).catch(()=>{});window.addEventListener("rd:plus-changed",update);return()=>{active=false;window.removeEventListener("rd:plus-changed",update);};},[api,session?.sessionToken,loginSequence]);
  useEffect(()=>{if(loginSequence>seen.current)setDismissed(false);},[loginSequence]);
  if(!session?.userId || !ready || !status || status.freePlus)return null;
  const promotional=status.active&&status.expiresAtMs===LAUNCH_END_MS;
  const expired=!status.active && Boolean(status.redeemedPromoCodes?.length) && Date.now()>=LAUNCH_END_MS;
  const reminder=!status.priority && !status.founderRateEligible && !status.referralOffer && loginSequence>seen.current && !dismissed && (!status.hasPaymentMethod||expired);
  if(!reminder)return null;
  function dismiss() {
    seen.current = loginSequence;
    setDismissed(true);
  }
  function account(){dismiss();window.location.hash="#/settings";window.dispatchEvent(new CustomEvent("rd:settings-section",{detail:"plan"}));}
  return <Sheet title={expired?"Your complimentary Plus has ended":promotional?"Keep Plus after the launch":"Plus billing is optional"} eyebrow="BILLING IS YOUR CHOICE" onClose={dismiss}><div className="rd-account-notice"><p>{expired?"Subscribe to reactivate Plus. Your free account and safety controls remain available.":promotional?"Enroll only if you want CAD $7.99 monthly from January 1, 2027, Pacific time, until canceled. No charge today.":"Plus costs CAD $7.99 monthly from checkout until canceled. Billing is optional."}</p><p>You can close this reminder and continue using your free account.</p><button className="rd-btn primary" onClick={account}>Open billing settings</button><button className="rd-btn" onClick={dismiss}>Remind me later</button></div></Sheet>;
}
